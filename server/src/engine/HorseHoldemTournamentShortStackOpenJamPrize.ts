/**
 * HOLD'EM TOURNAMENT SHORT-STACK OPEN JAM, PRICED ON PRIZE VALUE AND THE COST OF WAITING
 * (holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost, default OFF; built 2026-12-21 by PLO lead-24 worker
 * shortstack24, rebuilt the same day by shortfix24 before any grade; owner order Dec 21 11:38 AM: the shorter Horse stacks
 * must understand the value and position they are in, how important it is to finish in the money, and protect their stack;
 * standing rulings: no blanket rule, not passive, priced from the cards, the price, the stacks and measured data).
 *
 * WHY. A short Horse that is folded to shoves from the chip push/fold table, which has no prize input: near the money its
 * shoves win chips and lose prize money (within 2% of the money -4.35 +/- 1.00 hundredths of a percent of the prizes per
 * shove, n 1,011; on the bubble -33.8 +/- 10.6, n 372; independent check, lane shortverify24/REPORT.md).
 *
 * WHAT. The first-in all in of a Horse with at most SHORT_OPEN_JAM_MAX_BB big blinds is compared with folding in prize value:
 *   - prize value = exact Malmuth-Harville over the WHOLE field (PrizeValue below), by quadrature: no draw, no order
 *     dependence. The first build read a 240,000-draw clock sample, and reordering the other tables' stacks flipped 11%
 *     of the spots.
 *   - the shove: uncalled, or called by each player behind with the solved push/fold table's range for the seat he really
 *     holds (the posted blinds, not the button: the small blind can be dead), the Horse's exact equity against that range;
 *     a second caller calls with that table's range against the tightest shove at SHORT_OPEN_JAM_OVERCALL_BUBBLE.
 *   - the fold: the stack behind, less the cost of waiting: a share of one orbit of forced bets (by depth) and a share of
 *     the next hand's. Each share is the highest that any stage showed after 99,973 real first-in folds (Dec 4-21; lane
 *     shortfix24/m/waitfit.py), so the shove goes only where folding wins even when it is charged its dearest.
 * Pure: public stacks, the payout ladder, seats and the Horse's own cards. No identity beyond the stack slots.
 */
import type { Card } from '../types.js';
import { bigBlindAnteTotal } from './AnteMath.js';
import { deadButtonPositions } from './deadButton.js';
import { headsUpButtonSeat } from './headsUpButton.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import { NASH_PUSH_FOLD_V2 } from './HorseNashPushFoldV2.data.js';
import { nashV2CallProbabilities, type NashCallerKind } from './HorseNashPushFoldV2.js';

/** The deepest stack (the Horse's chips in this hand, big blinds) whose first-in shove is priced. */
export const SHORT_OPEN_JAM_MAX_BB = 20;
/** The share of one orbit of forced bets charged to a fold, by the Horse's depth. */
export const SHORT_OPEN_JAM_ORBIT_SHARE_UNDER_8BB = 0.6;
export const SHORT_OPEN_JAM_ORBIT_SHARE_8_TO_15BB = 0.45;
export const SHORT_OPEN_JAM_ORBIT_SHARE_FROM_15BB = 0.25;
/** The share of the next hand's own forced bets charged to a fold on top. */
export const SHORT_OPEN_JAM_NEXT_HAND_SHARE = 0.2;
/** The bubble factor at which a second caller reads the call table (against a nine-behind shove). */
export const SHORT_OPEN_JAM_OVERCALL_BUBBLE = 2;
/** The next level is charged where it is due within this many minutes (hands start 45 s apart in the median). */
export const SHORT_OPEN_JAM_NEXT_LEVEL_MINUTES = 0.5;
/** A fold must beat the shove by more than this share of the prizes: above the quadrature's own error. */
export const SHORT_OPEN_JAM_MIN_EDGE = 1e-6;
/** The quadrature's step in the logarithm of the finishing clock. */
export const SHORT_OPEN_JAM_CLOCK_STEP = 0.2;

/** 1 - e^-x to 1e-10: a table of e^-(k/256) and a cubic step between its points (the hot line of the calculation). */
const EXP_TABLE = Float64Array.from({ length: 256 * 26 }, (_, k) => Math.exp(-k / 256));
function silentAt(x: number): number {
  if (!(x < 25)) return Math.exp(-x);
  const k = (x * 256) | 0;
  const d = x - k / 256;
  return EXP_TABLE[k]! * (1 - d * (1 - d * (0.5 - d / 6)));
}
const rungBy = (x: number): number =>
  x < 0.02 ? x * (1 - x * (0.5 - x * (1 / 6 - x / 24))) : 1 - silentAt(x);
/** The distribution being built (synchronous, never returned). */
let scratch = new Float64Array(1024);

let prizeValueWork = 0;
/** Multiply-adds spent on finishing-place distributions since the process started (the cost law; read by nothing that decides). */
export function shortOpenJamPrizeWork(): number {
  return prizeValueWork;
}

const NO_ROWS = new Float64Array(0);
const FIRST_STEP = Math.expm1(SHORT_OPEN_JAM_CLOCK_STEP);
const SECOND_STEP = Math.expm1(2 * SHORT_OPEN_JAM_CLOCK_STEP);

/** The players of the hand folded in so far, one node per stack in the order given: what each count of them (one
 *  column per count) is worth at every grid point. Two outcomes that begin with the same players share the nodes. */
interface TableNode {
  readonly before: TableNode | null;
  readonly stack: number;
  readonly width: number;
  /** column j is rows[j * size + grid point] */
  rows: Float64Array;
  size: number;
  upTo: number;
  readonly next: Map<number, TableNode>;
}

/**
 * The exact Malmuth-Harville prize value of one player, by quadrature. In that model every live player finishes at an
 * independent exponential clock with a rate proportional to his stack, and a player's place is one plus the players whose clock rang
 * before his. Given his clock t, the number ahead of him is a sum of independent yes/no trials, so its distribution is
 * computed exactly and the clock is integrated on a fixed grid. No random number is drawn; the other tables' stacks
 * are sorted first, so the same field gives the same value in any order. The fixed players' distribution at a grid point is
 * kept, so the stack changes of one decision (this table only) cost next to nothing.
 */
export class PrizeValue {
  private readonly rates: Float64Array;
  private readonly scale: number;
  /** by grid point: the clock, and the fixed players' part at it once asked for */
  private readonly clocks: number[] = [];
  private readonly kept: number[][] = [];
  /** the first grid point: about one chance in a hundred that anybody has rung */
  private readonly from: number;
  private readonly rateSum: number;
  /** a stack's chance to have rung by each grid point (from `from` on), filled as far as it was asked */
  private readonly rung = new Map<number, { upTo: number; chance: Float64Array }>();

  /** for `at`: the nodes of the hand's players, and the weight of every grid point for a stack asked about */
  private table: TableNode | null = null;
  private readonly weights = new Map<number, Float64Array>();

  constructor(
    otherTables: readonly number[],
    private readonly payouts: readonly number[],
    private readonly tableSeats: number,
    meanStack: number
  ) {
    this.scale = 1 / meanStack;
    this.rates = Float64Array.from(otherTables.filter((s) => s > 0)).sort();
    let sum = 0;
    for (let i = 0; i < this.rates.length; i++) {
      this.rates[i]! *= this.scale;
      sum += this.rates[i]!;
    }
    this.rateSum = sum;
    this.from = Math.floor(Math.log(1e-2 / (sum + tableSeats + 1)) / SHORT_OPEN_JAM_CLOCK_STEP);
  }

  private chances(stack: number, count: number): Float64Array {
    let kept = this.rung.get(stack);
    if (kept === undefined || kept.chance.length < count) {
      kept = { upTo: 0, chance: new Float64Array(count + 16) };
      this.rung.set(stack, kept);
    }
    const { chance } = kept;
    if (kept.upTo < count) {
      const { clocks } = this;
      const rate = stack * this.scale;
      for (let g = kept.upTo; g < count; g++) chance[g] = rungBy(rate * clocks[g]!);
      kept.upTo = count;
    }
    return chance;
  }

  /** Expected prize when j players of this table (0..tableSeats) and any number of the others rang before clock t. */
  private atClock(grid: number): number[] {
    const known = this.kept[grid];
    if (known) return known;
    const t = this.clocks[grid]!;
    // the rates are sorted: the big stacks at the end have all but surely rung (e^-25), so they are only counted
    const rates = this.rates;
    let open = rates.length;
    while (open > 0 && this.rates[open - 1]! * t > 25) open--;
    const certain = this.rates.length - open;
    const out: number[] = [];
    for (let j = 0; j <= this.tableSeats; j++) out.push(0);
    const paid = this.payouts.length - certain;
    if (paid <= 0) {
      this.kept[grid] = out;
      return out;
    }
    // dist[k + 2] = the chance that k have rung; two players are folded in at a time. [lo, hi]: the counts that carry
    // probability; a count of `paid` or more wins nothing, so it is not followed
    const size = Math.min(open, paid) + 6;
    if (scratch.length < size) scratch = new Float64Array(size * 2);
    const dist = scratch.fill(0, 0, size);
    dist[2] = 1;
    let lo = 0;
    let hi = 0;
    let mean = 0;
    let variance = 0;
    for (let i = 0; i < open && lo < paid; i += 2) {
      const p = rungBy(rates[i]! * t);
      const r = i + 1 < open ? rungBy(rates[i + 1]! * t) : 0;
      mean += p + r;
      variance += p * (1 - p) + r * (1 - r);
      const none = (1 - p) * (1 - r);
      const both = p * r;
      const one = 1 - none - both;
      // with ten or fewer players no count is ever further than this from the mean
      const reach = open <= 10 ? 10 : 6 * Math.sqrt(variance + 1) + 4;
      const top =
        open <= 10 ? Math.min(paid, hi + 2) : Math.min(paid, hi + 2, Math.ceil(mean + reach));
      for (let k = top + 2; k >= lo + 2; k--)
        dist[k] = dist[k]! * none + dist[k - 1]! * one + dist[k - 2]! * both;
      hi = top;
      prizeValueWork += hi - lo + 1;
      while (open > 10 && lo < mean - reach && lo < hi) dist[lo++ + 2] = 0;
    }
    for (let j = 0; j <= this.tableSeats; j++) {
      let sum = 0;
      for (let k = lo; k <= hi && k + j < paid; k++)
        sum += dist[k + 2]! * this.payouts[certain + k + j]!;
      out[j] = sum;
    }
    this.kept[grid] = out;
    return out;
  }

  /** The prize value of `hero` chips beside `table` (the other stacks of this table; zero = out). */
  of(hero: number, table: readonly number[], bustPaysPlace = true): number {
    const others = table.filter((s) => s > 0).sort((a, b) => a - b);
    if (!(hero > 0))
      return bustPaysPlace ? (this.payouts[this.rates.length + others.length] ?? 0) : 0;
    const rate = hero * this.scale;
    const count = Math.max(
      1,
      Math.ceil(Math.log(30 / rate) / SHORT_OPEN_JAM_CLOCK_STEP) - this.from + 1
    );
    while (this.clocks.length < count)
      this.clocks.push(Math.exp((this.from + this.clocks.length) * SHORT_OPEN_JAM_CLOCK_STEP));
    const rung = others.map((stack) => this.chances(stack, count));
    const local = new Float64Array(others.length + 1);
    // below the first grid point: first prize unless one other has rung (second order in the clock), summed in closed form
    const start = this.clocks[0]!;
    const first = this.payouts[0] ?? 0;
    const rest = this.rateSum + others.reduce((a, b) => a + b, 0) * this.scale;
    let value =
      SHORT_OPEN_JAM_CLOCK_STEP *
      rate *
      start *
      (first / Math.expm1(SHORT_OPEN_JAM_CLOCK_STEP) -
        ((first * (rest + rate) - (this.payouts[1] ?? 0) * rest) * start) /
          Math.expm1(2 * SHORT_OPEN_JAM_CLOCK_STEP));
    for (let g = 0; g < count; g++) {
      const x = rate * this.clocks[g]!;
      const weight = x * silentAt(x) * SHORT_OPEN_JAM_CLOCK_STEP;
      if (weight < 1e-12) continue;
      const prize = this.atClock(g);
      local[0] = 1;
      for (let i = 0; i < rung.length; i++) {
        const p = rung[i]![g]!;
        const q = 1 - p;
        local[i + 1] = local[i]! * p;
        for (let k = i; k > 0; k--) local[k] = local[k]! * q + local[k - 1]! * p;
        local[0]! *= q;
      }
      let sum = 0;
      for (let j = 0; j < local.length; j++) sum += local[j]! * prize[j]!;
      value += weight * sum;
    }
    return value;
  }

  /**
   * The same value as `of`, for a decision that asks about many outcomes of one hand: list the players an outcome leaves alone
   * first, in one order. What the outcomes have in common (those players, the Horse's own stack) is computed once. Equal to
   * `of` up to the order of the additions (1e-13 of the prizes; the all-in call's law).
   */
  at(hero: number, table: readonly number[]): number {
    let sum = 0;
    let players = 0;
    let last = 0;
    for (const stack of table)
      if (stack > 0) {
        sum += stack;
        players++;
        last = stack;
      }
    if (!(hero > 0)) return this.payouts[this.rates.length + players] ?? 0;
    if (players > this.tableSeats)
      throw new Error('PrizeValue.at: more players than the table was given');
    const rate = hero * this.scale;
    const count = Math.max(
      1,
      Math.ceil(Math.log(30 / rate) / SHORT_OPEN_JAM_CLOCK_STEP) - this.from + 1
    );
    while (this.clocks.length < count)
      this.clocks.push(Math.exp((this.from + this.clocks.length) * SHORT_OPEN_JAM_CLOCK_STEP));
    // every player but the last is folded in once for all the outcomes that begin with him; the last is read with the weights
    let node = (this.table ??= this.nodeAfter(null, 0));
    let left = players;
    for (const stack of table) {
      if (!(stack > 0)) continue;
      if (--left === 0) break;
      let next = node.next.get(stack);
      if (next === undefined) {
        next = this.nodeAfter(node, stack);
        node.next.set(stack, next);
      }
      node = next;
    }
    this.fill(node, count);
    // below the first grid point: as in `of`
    const start = this.clocks[0]!;
    const first = this.payouts[0] ?? 0;
    const rest = this.rateSum + sum * this.scale;
    let value =
      SHORT_OPEN_JAM_CLOCK_STEP *
      rate *
      start *
      (first / FIRST_STEP -
        ((first * (rest + rate) - (this.payouts[1] ?? 0) * rest) * start) / SECOND_STEP);
    let weight = this.weights.get(hero);
    if (weight === undefined) {
      weight = new Float64Array(count);
      for (let g = 0; g < count; g++) {
        const x = rate * this.clocks[g]!;
        const w = x * silentAt(x) * SHORT_OPEN_JAM_CLOCK_STEP;
        weight[g] = w < 1e-12 ? 0 : w;
      }
      this.weights.set(hero, weight);
    }
    const { rows, size } = node;
    if (players === 0) {
      for (let g = 0; g < count; g++) value += weight[g]! * rows[g]!;
    } else {
      const rung = this.chances(last, count);
      for (let g = 0; g < count; g++) {
        const p = rung[g]!;
        value += weight[g]! * (rows[g]! * (1 - p) + rows[size + g]! * p);
      }
    }
    prizeValueWork += 2 * count;
    return value;
  }

  private nodeAfter(before: TableNode | null, stack: number): TableNode {
    const width = before === null ? this.tableSeats + 1 : before.width - 1;
    return { before, stack, width, rows: NO_ROWS, size: 0, upTo: 0, next: new Map() };
  }

  /** The columns of a node up to `count` grid points. */
  private fill(node: TableNode, count: number): void {
    if (node.upTo >= count) return;
    const { before, width, upTo } = node;
    if (before !== null) this.fill(before, count);
    if (node.size < count) {
      const size = count + 16;
      const grown = new Float64Array(size * width);
      for (let j = 0; j < width; j++)
        for (let g = 0; g < upTo; g++) grown[j * size + g] = node.rows[j * node.size + g]!;
      node.rows = grown;
      node.size = size;
    }
    const { rows, size } = node;
    if (before === null) {
      for (let g = upTo; g < count; g++) {
        const prize = this.atClock(g);
        for (let j = 0, k = g; j < width; j++, k += size) rows[k] = prize[j]!;
      }
    } else {
      const rung = this.chances(node.stack, count);
      const from = before.rows;
      for (let j = 0; j < width; j++) {
        const into = j * size;
        const none = j * before.size;
        const one = none + before.size;
        for (let g = upTo; g < count; g++) {
          const p = rung[g]!;
          rows[into + g] = from[none + g]! * (1 - p) + from[one + g]! * p;
        }
      }
      prizeValueWork += (count - upTo) * width;
    }
    node.upTo = count;
  }
}

/** One live player still to act behind the Horse. */
export interface ShortOpenJamOpponent {
  /** his chips in this hand (stack plus what he has posted live) */
  chips: number;
  /** what he has posted live */
  bet: number;
  /** the blind he really posted, or an unposted seat */
  kind: NashCallerKind;
}

export interface ShortOpenJamPrizeInput {
  /** the Horse's own two cards */
  cards: readonly Card[];
  /** the Horse's chips in this hand (stack plus what it has posted live) and that live post */
  heroChips: number;
  heroBet: number;
  /** the pot now (blinds and antes) */
  pot: number;
  /** the players still to act behind, in the order they act */
  behind: readonly ShortOpenJamOpponent[];
  /** the chips left behind of this table's players who have folded */
  folded: readonly number[];
  /** the live stacks of every other table */
  otherTables: readonly number[];
  /** the payout ladder (any scale) */
  payouts: readonly number[];
  bigBlind: number;
  /** dead ante in big blinds (the table's key) */
  anteBB: number;
  /** chips of one orbit of forced bets, and of the Horse's next hand */
  orbitChips: number;
  nextHandChips: number;
  /** the share of the award paid by place (1 outside bounty events); the rest is linear in chips */
  payoutWeight: number;
  bustPaysPlace?: boolean;
}

export interface ShortOpenJamPrizeResult {
  /** prize value of the shove and of the fold after its waiting cost, as shares of the prizes */
  shove: number;
  fold: number;
  /** the fold before its waiting cost, and the chance nobody calls (receipts and tests) */
  foldFree: number;
  uncalled: number;
}

const COMBOS = NASH_PUSH_FOLD_V2.classes.map((c) =>
  c.length === 2 ? 6 : c.endsWith('s') ? 4 : 12
);
const callShare = (range: Float64Array): number => {
  let sum = 0;
  for (let k = 0; k < 169; k++) sum += range[k]! * COMBOS[k]!;
  return sum / 1326;
};

/** The share of an orbit's forced bets a fold is charged at this depth. */
export function shortOpenJamOrbitShare(depthBB: number): number {
  if (depthBB < 8) return SHORT_OPEN_JAM_ORBIT_SHARE_UNDER_8BB;
  if (depthBB < 15) return SHORT_OPEN_JAM_ORBIT_SHARE_8_TO_15BB;
  return SHORT_OPEN_JAM_ORBIT_SHARE_FROM_15BB;
}

/** The shove against the fold in prize value; null where it cannot be priced (the shove then stands). */
export function shortStackOpenJamPrize(
  input: ShortOpenJamPrizeInput
): ShortOpenJamPrizeResult | null {
  const { heroChips, heroBet, pot, behind, bigBlind: bb } = input;
  if (!(heroChips > 0) || !(bb > 0) || !(pot >= 0) || behind.length === 0) return null;
  if (behind.some((p) => !(p.chips > 0))) return null;
  const payouts = input.payouts.map((p) => (Number.isFinite(p) && p > 0 ? p : 0));
  const mass = payouts.reduce((a, b) => a + b, 0);
  if (!(mass > 0)) return null;
  const folded = input.folded.filter((s) => s > 0);
  const chipsInPlay =
    input.otherTables.reduce((a, s) => a + (s > 0 ? s : 0), 0) +
    folded.reduce((a, b) => a + b, 0) +
    (heroChips - heroBet) +
    behind.reduce((a, p) => a + p.chips - p.bet, 0) +
    pot;
  const live = input.otherTables.filter((s) => s > 0).length + folded.length + 1 + behind.length;
  if (live < 3) return null;
  const field = new PrizeValue(
    input.otherTables,
    payouts,
    folded.length + behind.length,
    chipsInPlay / live
  );
  const weight = Math.max(0, Math.min(1, input.payoutWeight));
  const bustPaysPlace = input.bustPaysPlace !== false;
  // the chips behind of the players still to act once the hand is over: his own post is in the pot
  const left = behind.map((p) => p.chips - p.bet);
  const value = (hero: number, change: ReadonlyArray<readonly [number, number]>): number => {
    const table = [...left, ...folded];
    for (const [i, chips] of change) table[i] = chips;
    const chips = Math.max(0, hero);
    return (
      (weight * field.of(chips, table, bustPaysPlace)) / mass + ((1 - weight) * chips) / chipsInPlay
    );
  };

  // ---- the shove
  const ranges = (jammerBehind: number, bubble: number) =>
    behind.map((p) => {
      const risk = Math.min(heroChips, p.chips);
      const range = nashV2CallProbabilities({
        jammerBehind,
        callerKind: p.kind,
        depthBB: risk / bb,
        anteBB: input.anteBB,
        bubble,
      });
      const share = range === null ? 0 : callShare(range);
      const equity = share > 1e-9 ? holdemExactHeadsUpEquity(input.cards, range!) : 0.5;
      return { risk, share, equity };
    });
  const first = ranges(behind.length, 1);
  const second = ranges(9, SHORT_OPEN_JAM_OVERCALL_BUBBLE);
  if (first.some((c) => c.equity === null) || second.some((c) => c.equity === null)) return null;
  const deadAgainst = (contested: number, callers: readonly number[]): number => {
    let dead = pot - Math.min(heroBet, contested);
    for (const i of callers) dead -= Math.min(behind[i]!.bet, contested);
    return Math.max(0, dead);
  };
  let reach = 1;
  let shove = 0;
  for (let i = 0; i < behind.length; i++) {
    const x = first[i]!;
    const called = reach * x.share;
    reach *= 1 - x.share;
    if (!(called > 1e-12)) continue;
    let alone = 1;
    for (let k = i + 1; k < behind.length; k++) alone *= 1 - second[k]!.share;
    const dead = deadAgainst(x.risk, [i]);
    const eq = x.equity!;
    const headsUp =
      eq * value(heroChips + x.risk + dead, [[i, behind[i]!.chips - x.risk]]) +
      (1 - eq) * value(heroChips - x.risk, [[i, behind[i]!.chips + x.risk + dead]]);
    shove += called * alone * headsUp;
    if (called * (1 - alone) < SHORT_OPEN_JAM_MIN_EDGE) {
      shove += called * (1 - alone) * headsUp;
      continue;
    }
    // a second caller: the three-way chance from the two pairwise odds, the bigger caller holding the side pot
    let mass3 = 0;
    let sum3 = 0;
    for (let j = i + 1; j < behind.length; j++) {
      const y = second[j]!;
      if (!(y.share > 1e-9)) continue;
      let w = y.share;
      for (let k = i + 1; k < behind.length; k++)
        if (k !== j) w *= 1 - Math.min(second[k]!.share, 0.99);
      const eqY = Math.max(1e-9, y.equity!);
      const win = 1 / (1 + (1 - eq) / Math.max(1e-9, eq) + (1 - eqY) / eqY);
      const iBig = x.risk >= y.risk;
      const [big, small, risk, less] = iBig ? [i, j, x.risk, y.risk] : [j, i, y.risk, x.risk];
      const dead3 = deadAgainst(risk, [i, j]);
      mass3 += w;
      sum3 +=
        w *
        (win *
          value(heroChips + x.risk + y.risk + dead3, [
            [i, behind[i]!.chips - x.risk],
            [j, behind[j]!.chips - y.risk],
          ]) +
          (1 - win) *
            value(heroChips - risk, [
              [small, behind[small]!.chips - less],
              [big, behind[big]!.chips + risk + less + dead3],
            ]));
    }
    shove += called * (1 - alone) * (mass3 > 0 ? sum3 / mass3 : headsUp);
  }
  shove += reach * value(heroChips - heroBet + pot, []);

  // ---- the fold: the pot goes to the last player to act (who wins it moves the Horse's value by nothing that matters)
  const last = behind.length - 1;
  const foldAt = (cost: number) =>
    value(heroChips - heroBet - Math.max(0, cost), [[last, left[last]! + pot]]);
  const foldFree = foldAt(0);
  const waiting =
    shortOpenJamOrbitShare(heroChips / bb) * (foldFree - foldAt(input.orbitChips)) +
    SHORT_OPEN_JAM_NEXT_HAND_SHARE *
      (input.nextHandChips > 0 ? foldFree - foldAt(input.nextHandChips) : 0);
  return { shove, fold: foldFree - waiting, foldFree, uncalled: reach };
}

/** One level's forced bets, as the table carries them. */
export interface ForcedBetLevel {
  smallBlind: number;
  bigBlind: number;
  /** the ante as the table carries it (gs.ante) */
  ante: number;
}

/**
 * The forced bets a seat posts in the NEXT hand, from the engine's own blind rule (deadButton.ts at three or more dealt,
 * headsUpButton.ts at two), so the engine, its law and its grade share one answer: the big blind moves one dealt seat, the
 * small blind is the seat that posted the big blind now. The first build rotated the button instead, which is one seat
 * wrong whenever the small blind is dead (it charged the next big blind a small blind and the seat after it the big
 * blind). `level` is the level the next hand is dealt at. Chips; null where this hand's big blind is unknown.
 */
export function nextHandForcedBets(args: {
  /** the seats dealt into this hand */
  seats: readonly number[];
  seat: number;
  /** the seats that posted this hand's blinds; smallBlind null = dead */
  posted: { smallBlind: number | null; bigBlind: number };
  level: ForcedBetLevel;
  bigBlindAnte: boolean;
}): number | null {
  const seats = [...new Set(args.seats)].sort((a, b) => a - b);
  const { smallBlind: lastSmall, bigBlind: lastBig } = args.posted;
  if (seats.length < 2 || !seats.includes(args.seat) || !(lastBig > 0)) return null;
  let small: number | null;
  let big: number;
  if (seats.length === 2) {
    const button = headsUpButtonSeat(seats, lastBig);
    if (button === null) return null;
    small = button;
    big = seats.find((s) => s !== button)!;
  } else {
    // a dead small blind still held a seat; the blinds of the next hand do not depend on which
    const next = deadButtonPositions(seats, {
      smallBlind: lastSmall ?? lastBig,
      bigBlind: lastBig,
    });
    if (next === null) return null;
    small = next.smallBlind;
    big = next.bigBlind;
  }
  const { smallBlind, bigBlind, ante } = args.level;
  let cost = !args.bigBlindAnte && ante > 0 ? ante : 0;
  if (args.seat === small) cost += Math.max(0, smallBlind);
  if (args.seat === big)
    cost +=
      Math.max(0, bigBlind) +
      (args.bigBlindAnte ? bigBlindAnteTotal(ante, seats.length, bigBlind) : 0);
  return cost;
}
