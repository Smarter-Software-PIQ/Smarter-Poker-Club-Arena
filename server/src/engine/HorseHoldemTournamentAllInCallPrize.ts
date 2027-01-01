/**
 * A CALL OF AN ALL IN, PRICED ON PRIZE VALUE WITH THE PLAYERS STILL BEHIND
 * (holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls, default OFF; PLO lead-24 worker shortcalls24, 2026-12-21; owner order
 * Dec 21: a short stack must understand the value and position it is in, how important it is to finish in the money, and
 * protect its stack; standing rulings: no blanket rule, not passive, a 20+ bb stack calls an all in of under 3 bb).
 *
 * WHY (lane shortcalls24, hands dealt Dec 4-21; docs/horse-root-causes.d/the-all-in-call-price-read-no-prize-and-no-over-callers.md).
 * Horses' cold calls of all ins near the money lose prize value although holdemTournamentAllInCallIsPriced is on. The calls
 * that CLOSE the action are right at every stage; the loss sits where players are still behind. (1) A lone first-in all in is
 * answered by the chip Nash first-caller chart, and the live price stands aside there: no prize, no player behind. (2) Where
 * the live price does run it prices one over-caller at half his Nash range; measured, a called all in is called again by 8 to
 * 33% of the players behind at 3 to 10 bb to add, by 56 to 88% of them under 3 bb.
 *
 * WHAT. Both answers are valued in prize money over the whole field:
 *  - CALL: every combination of up to three opponents (the all ins and callers in the pot, then the players behind at their
 *    measured rate of calling an all in that has been called). Side pots are settled layer by layer: the Horse's share of the
 *    layer it contests with one player is the class equity against his range, with two or three the computed multiway table;
 *  - FOLD: the all in is answered by the players behind at their measured rates without the Horse, and the pot goes to one of
 *    those left in it (somebody else's bust is worth money to a Horse that folded);
 *  - each final state is the Horse's exact Malmuth-Harville equity (PrizeValue, the open-jam option's: computed, no draw), less the measured share
 *    of an orbit's forced bets that waiting really costs a short stack, on both sides alike; in a bounty event plus the bounty
 *    money still in play that its chips stand for.
 * The all in is read from the measured range of its role (HorseHoldemTournamentJamByRole), a caller as the top of all hands at
 * his measured calling rate. PLAYERS BEHIND: all of them, up to three opponents, at measured rates. Pure: no clock, no random draw, no identity, no unshown card.
 */
import type { Card } from '../types.js';
import {
  HOLDEM_CLASSES,
  holdemClassOf,
  holdemTopRange,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { jamByRoleRange, jamByRoleRead, type JamRole } from './HorseHoldemTournamentExactHead.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import { ocBandOf, ocMultiwayShare } from './HorseHoldemTournamentShortStackReshoveOverCalls.js';
import {
  ALL_IN_ANSWER_ADD_EDGES,
  ALL_IN_ANSWER_RATES,
  ALL_IN_CALLED_SHARE,
} from './HorseHoldemTournamentAllInAnswers.data.js';
import {
  PrizeValue,
  shortOpenJamPrizeWork,
} from './HorseHoldemTournamentShortStackOpenJamPrize.js';

/** The multiway table holds the Horse against at most three opponents. */
export const ALL_IN_CALL_MAX_OPPONENTS = 3;
/** A combination of answers less likely than this is not followed (its weight goes to the ones that are). */
export const ALL_IN_CALL_MIN_BRANCH = 0.005;
/**
 * What waiting costs: the share of one orbit's forced bets a folding stack really loses in prize value over the next orbit.
 * Measured on Horses' folds, hands dealt Dec 4-21 (scripts/ops/horse-tournament-prize-by-decision.mjs reads it again every
 * week): 0.14 +/- 0.05 at 18 bb or less, 0.02 +/- 0.06 at 18 to 30 bb. Full below the first depth, none from the second.
 */
export const ALL_IN_CALL_WAITING_SHARE = 0.14;
export const ALL_IN_CALL_WAITING_FULL_BB = 15;
export const ALL_IN_CALL_WAITING_NONE_BB = 21;
/** The live answer is overturned only where the price clears this many standard errors of the equity it read. */
export const ALL_IN_CALL_CLEAR_SE = 1;

export type AllInAnswerRole = 'open' | 'sb' | 'bb' | 'raiser' | 'caller';
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** A player's measured rate of continuing against an all in called by `callers` so far: the most specific kept cell. */
export function allInAnswerRate(
  callers: number,
  kind: 'first' | 'over',
  role: AllInAnswerRole,
  addBB: number,
  behindBB: number
): { rate: number; cell: string } {
  const nc = Math.max(0, Math.min(2, callers));
  let a = ALL_IN_ANSWER_ADD_EDGES.findIndex((e) => addBB < e);
  if (a < 0) a = ALL_IN_ANSWER_ADD_EDGES.length;
  const s = addBB >= behindBB - 1e-9 ? 'c' : addBB / behindBB >= 0.5 ? 'h' : 'l';
  const role2 = `${nc}|${kind}|${role}|${a}`;
  let cell = `${role2}|${s}`;
  let c = ALL_IN_ANSWER_RATES[cell];
  if (!c) c = ALL_IN_ANSWER_RATES[(cell = role2)];
  if (!c) c = ALL_IN_ANSWER_RATES[(cell = `${nc}|*|${role}|${a}`)];
  if (!c) c = ALL_IN_ANSWER_RATES[(cell = `${nc}|*|*|${a}`)];
  if (!c) c = ALL_IN_ANSWER_RATES[(cell = `${nc}`)];
  if (c) return { rate: c.rate, cell };
  throw new Error('all-in answers: no cell');
}

/**
 * The measured reads a price is made of. One set per population: the option that prices people and Horses apart
 * (HorseHoldemTournamentAllInCallBothPopulations.ts) asks the same price twice, once with each set. Null: not measured there.
 */
export interface AllInCallReads {
  answer(
    callers: number,
    kind: 'first' | 'over',
    role: AllInAnswerRole,
    addBB: number,
    behindBB: number
  ): number | null;
  jam(
    role: JamRole,
    depthBB: number,
    behind: number,
    heroClass: number
  ): { cell: string; equity: number; se: number } | null;
  range(cell: string): HoldemClassRange | null;
  /** the all-in player's share of the pot when one player called him */
  calledShare(kind: 'first' | 'over'): number | null;
}
/** The tables fitted on every player together (this option's own; refuted against people, docs/horse-fitted-shades.json). */
const POOLED_READS: AllInCallReads = {
  answer: (callers, kind, role, addBB, behindBB) =>
    allInAnswerRate(callers, kind, role, addBB, behindBB).rate,
  jam: jamByRoleRead,
  range: jamByRoleRange,
  calledShare: (kind) => ALL_IN_CALLED_SHARE[kind].rate,
};

/** The top of all hands at a measured rate, and a jam cell, each with its place in the multiway table. Pure functions of the
 *  tables (at most one entry per table cell), kept so a price does not build them again. */
interface HeldRange {
  readonly range: HoldemClassRange;
  readonly band: number;
}
const topRanges = new Map<number, HeldRange>();
const jamRanges = new WeakMap<AllInCallReads, Map<string, HeldRange>>();
function topRangeAt(rate: number): HeldRange {
  let held = topRanges.get(rate);
  if (held === undefined) {
    const range = holdemTopRange(Math.max(rate, 1 / 1326));
    held = { range, band: ocBandOf(range) };
    topRanges.set(rate, held);
  }
  return held;
}
function jamRangeOf(reads: AllInCallReads, cell: string): HeldRange | null {
  let mine = jamRanges.get(reads);
  if (mine === undefined) jamRanges.set(reads, (mine = new Map()));
  let held = mine.get(cell);
  if (held === undefined) {
    const range = reads.range(cell);
    if (range === null) return null;
    held = { range, band: ocBandOf(range) };
    mine.set(cell, held);
  }
  return held;
}

/** A player other than the Horse who still holds cards. Chips. */
export interface AllInCallPlayer {
  /** chips now: behind plus this street's bet */
  total: number;
  bet: number;
  role: AllInAnswerRole;
}
/** ... already in the pot at the bet faced (all in, or a caller of the all in). */
export interface AllInCallOpponent extends AllInCallPlayer {
  /** the all in's role for its measured range; null: he called (his range is the top at his measured calling rate). The player
   *  who set the bet faced comes first */
  jam: { role: JamRole; depthBB: number; behind: number } | null;
}
export interface AllInCallSpot {
  hero: readonly Card[];
  /** the Horse's chips now (behind plus this street's bet) and its bet */
  heroTotal: number;
  heroBet: number;
  /** the bet faced (this street's level) and the whole pot now */
  level: number;
  pot: number;
  bigBlind: number;
  /** one orbit's forced bets at this level */
  orbitChips: number;
  /** the all in is first in, or over a raise */
  kind: 'first' | 'over';
  inPot: readonly AllInCallOpponent[];
  /** in the order they act */
  behind: readonly AllInCallPlayer[];
  /** every other live stack of the event (this table's folded players included, players of this hand not) */
  field: readonly number[];
  payouts: readonly number[];
  /** prize units one chip stands for in bounty money still in play (0 outside bounty events) */
  bountyPerChip: number;
}
export interface AllInCallPrice {
  /** prize value of each answer, in the payouts' units */
  call: number;
  fold: number;
  /** the standard error the measured jam range puts on call - fold (0 where the verdict is the call) */
  error: number;
  verdict: 'call' | 'fold';
  /** the price clears its error: only then may it overturn the live answer */
  clear: boolean;
  /** the Horse's equity against the main all in alone, and the chance that somebody behind over-calls */
  equity: number;
  overCalled: number;
  work: number;
}

interface Contestant {
  total: number;
  bet: number;
  /** chips he has in when the hand is all in, at most the level faced */
  put: number;
  share: number;
  band: number;
}

/** The prize value of the field outside this hand: the same object prices a spot under any reads. */
export function allInCallField(s: AllInCallSpot): PrizeValue {
  const everyone = [s.heroTotal, ...s.inPot.map((o) => o.total), ...s.behind.map((p) => p.total)];
  const total = everyone.reduce((a, b) => a + b, 0) + s.field.reduce((a, b) => a + b, 0);
  const live = everyone.length + s.field.filter((x) => x > 0).length;
  return new PrizeValue(s.field, s.payouts, everyone.length - 1, total / live);
}

/** The price on the predecessor's pooled tables (or the supplied reads). */
export function priceAllInCallOnPrize(
  s: AllInCallSpot,
  reads: AllInCallReads = POOLED_READS,
  shared: PrizeValue | null = null
): AllInCallPrice | null {
  return priceAllInCallWithReads(s, reads, shared);
}

/** The price under explicit population reads (never defaults to the pooled tables), or null where it cannot be had. */
export function priceAllInCallWithReads(
  s: AllInCallSpot,
  reads: AllInCallReads,
  /** the field's prize value, where a caller prices the same spot more than once (allInCallField) */
  shared: PrizeValue | null = null
): AllInCallPrice | null {
  const bb = s.bigBlind;
  if (!(bb > 0) || !(s.heroTotal > s.heroBet) || !(s.level > s.heroBet) || !(s.pot > 0))
    return null;
  if (s.inPot.length < 1 || s.inPot.length > ALL_IN_CALL_MAX_OPPONENTS) return null;
  if (s.hero.length !== 2 || !s.payouts.some((p) => p > 0)) return null;
  const cls = holdemClassOf(s.hero[0], s.hero[1]);
  const heroClass = cls ? HOLDEM_CLASSES.indexOf(cls) : -1;
  if (heroClass < 0) return null;

  // ---- who is in, and what he holds
  const inPot: Contestant[] = [];
  let equity: number | null = null;
  let equitySe = 0;
  let calledSoFar = 0;
  for (const o of s.inPot) {
    let held: HeldRange | null;
    let share: number | null;
    if (o.jam !== null) {
      const read = reads.jam(o.jam.role, o.jam.depthBB, o.jam.behind, heroClass);
      held = read ? jamRangeOf(reads, read.cell) : null;
      // the class equity with the Horse's own cards removed from the range
      share = held ? equityVsRange(s.hero, held.range) : null;
      if (equity === null && read && share !== null) {
        equity = share;
        equitySe = read.se;
      }
    } else {
      const put = Math.min(o.total, s.level);
      const r = reads.answer(calledSoFar, s.kind, o.role, put / bb, o.total / bb);
      if (r === null) return null;
      held = topRangeAt(r);
      share = equityVsRange(s.hero, held.range);
      calledSoFar++;
    }
    if (held === null || share === null) return null;
    inPot.push({
      total: o.total,
      bet: o.bet,
      put: o.bet,
      share,
      band: held.band,
    });
  }
  if (equity === null) return null;
  const callersNow = s.inPot.filter((o) => o.jam === null).length;
  const later = s.behind
    .map((p) => ({ ...p, add: Math.min(p.total, s.level) - p.bet }))
    .filter((p) => p.add > 0);
  let unread = false;
  const answer = (p: (typeof later)[number], callers: number) => {
    const rate = reads.answer(callers, s.kind, p.role, p.add / bb, (p.total - p.bet) / bb);
    if (rate === null) unread = true;
    return clamp01(rate ?? 0);
  };
  // a caller holds the top of all hands at his calling rate: one reading per rate (several players share a cell)
  const topAt = new Map<number, { share: number; band: number }>();
  const asCaller = (p: (typeof later)[number], rate: number): Contestant => {
    let top = topAt.get(rate);
    if (top === undefined) {
      const held = topRangeAt(rate);
      top = { share: equityVsRange(s.hero, held.range) ?? 0.5, band: held.band };
      topAt.set(rate, top);
    }
    return { total: p.total, bet: p.bet, put: Math.min(p.total, s.level), ...top };
  };

  // ---- the prize value of a state
  const spent = shortOpenJamPrizeWork();
  const field = shared ?? allInCallField(s);
  // `others`: the players an outcome leaves alone come first, so the outcomes share them
  const prize = (chips: number, others: readonly number[]): number => field.at(chips, others);
  const value = (chips: number, others: readonly number[]): number => {
    const v = prize(chips, others);
    if (!(chips > 0)) return v;
    const short = clamp01(
      (ALL_IN_CALL_WAITING_NONE_BB - chips / bb) /
        (ALL_IN_CALL_WAITING_NONE_BB - ALL_IN_CALL_WAITING_FULL_BB)
    );
    const wait =
      short > 0
        ? ALL_IN_CALL_WAITING_SHARE *
          short *
          (v - prize(Math.max(chips - s.orbitChips, chips * 0.02), others))
        : 0;
    return v - wait + s.bountyPerChip * chips;
  };
  const rest = (skip: ReadonlySet<number>): number[] =>
    later.filter((_, i) => !skip.has(i)).map((p) => p.total - p.bet);
  const idle = s.behind
    .filter((p) => !(Math.min(p.total, s.level) - p.bet > 0))
    .map((p) => p.total);

  // ---- the ways the players behind answer: [probability, who calls (index into later), at which rate]
  const follow = (
    callers: number,
    room: number
  ): Array<{ p: number; who: Array<[number, number]> }> => {
    const out: Array<{ p: number; who: Array<[number, number]> }> = [];
    const walk = (i: number, p: number, who: Array<[number, number]>) => {
      if (p < ALL_IN_CALL_MIN_BRANCH) return;
      if (i === later.length || who.length >= room) {
        out.push({ p, who });
        return;
      }
      const r = answer(later[i], callers + who.length);
      walk(i + 1, p * (1 - r), who);
      walk(i + 1, p * r, [...who, [i, r]]);
    };
    walk(0, 1, []);
    const mass = out.reduce((a, b) => a + b.p, 0);
    return out.map((b) => ({ p: b.p / mass, who: b.who }));
  };

  // ---- CALL
  const heroPut = Math.min(s.heroTotal, s.level);
  const settleCall = (opp: readonly Contestant[], others: readonly number[]): [number, number] => {
    const left = opp.map((o) => o.total - o.put);
    const dead = s.pot - s.heroBet - opp.reduce((a, o) => a + o.bet, 0);
    const levels = [...new Set([heroPut, ...opp.map((o) => o.put)])].sort((a, b) => a - b);
    // the layers the Horse is in: [size, its share, the players in it]
    const layers: Array<{ size: number; share: number; top: number }> = [];
    let above = 0;
    let prev = 0;
    levels.forEach((lv, li) => {
      const inIt = opp.filter((o) => o.put >= lv - 1e-9);
      const heroIn = heroPut >= lv - 1e-9;
      const size = (lv - prev) * (inIt.length + (heroIn ? 1 : 0)) + (li === 0 ? dead : 0);
      prev = lv;
      if (!heroIn) {
        above += size;
        return;
      }
      const share =
        inIt.length === 0
          ? 1
          : inIt.length === 1
            ? inIt[0].share
            : ocMultiwayShare(
                heroClass,
                inIt.map((o) => o.band)
              );
      const before = layers.length > 0 ? layers[layers.length - 1].share : 0;
      layers.push({ size, share: Math.max(share, before), top: lv });
    });
    // chips above the Horse's stack go back to the players who put them in (the larger ones), in equal parts
    if (above > 0) {
      const big = opp.map((o, i) => [o.put, i]).filter(([put]) => put > heroPut + 1e-9);
      for (const [, i] of big) left[i] += above / big.length;
    }
    let v = 0;
    let won = 0;
    // the Horse wins every layer from j up and loses the ones below: the shares grow with the layer, so these are the outcomes
    for (let j = 0; j <= layers.length; j++) {
      const p =
        j === 0
          ? layers[0].share
          : j === layers.length
            ? 1 - layers[layers.length - 1].share
            : layers[j].share - layers[j - 1].share;
      if (!(p > 1e-9)) continue;
      const mine = layers.slice(j).reduce((a, l) => a + l.size, 0);
      const lost = layers.slice(0, j).reduce((a, l) => a + l.size, 0);
      const chips = s.heroTotal - heroPut + mine;
      if (j === 0) {
        v += p * value(chips, [...others, ...left]);
        won += p;
        continue;
      }
      // who beat the Horse: a player whose chips reach the last layer it lost, and (unless it lost all) not the next one
      const beat = opp
        .map((o, i) => ({ i, o }))
        .filter(
          ({ o }) =>
            o.put >= layers[j - 1].top - 1e-9 &&
            (j === layers.length || o.put < layers[j].top - 1e-9)
        );
      const weight = beat.reduce((a, b) => a + (1 - b.o.share), 0) || 1;
      for (const { i, o } of beat) {
        const after = left.slice();
        after[i] += lost;
        v += ((p * (1 - o.share)) / weight) * value(chips, [...others, ...after]);
      }
    }
    return [v, won];
  };
  let call = 0;
  let overCalled = 0;
  for (const b of follow(callersNow + 1, ALL_IN_CALL_MAX_OPPONENTS - inPot.length)) {
    const opp = [...inPot, ...b.who.map(([i, r]) => asCaller(later[i], r))];
    const others = [...rest(new Set(b.who.map(([i]) => i))), ...idle];
    call += b.p * settleCall(opp, others)[0];
    if (b.who.length > 0) overCalled += b.p;
  }

  // ---- FOLD
  const heroLeft = s.heroTotal - s.heroBet;
  const called = reads.calledShare(s.kind);
  if (called === null) return null;
  const settleFold = (opp: readonly Contestant[], others: readonly number[]): number => {
    const sorted = opp.map((o) => o.put).sort((a, b) => b - a);
    // what no opponent matched goes back
    const matched = sorted.length > 1 ? sorted[1] : sorted[0];
    const put = opp.map((o) => (sorted.length > 1 ? Math.min(o.put, matched) : o.put));
    const dead = s.pot - opp.reduce((a, o) => a + o.bet, 0);
    const jam = clamp01(called);
    let v = 0;
    opp.forEach((w, i) => {
      const p = opp.length === 1 ? 1 : i === 0 ? jam : (1 - jam) / (opp.length - 1);
      const after = opp.map(
        (o, k) =>
          o.total -
          put[k] +
          (k === i
            ? put.reduce((a, c) => a + Math.min(c, put[i]), 0) + dead
            : Math.max(0, put[k] - put[i]))
      );
      v += p * value(heroLeft, [...others, ...after]);
    });
    return v;
  };
  let fold = 0;
  const room = Math.max(0, ALL_IN_CALL_MAX_OPPONENTS - inPot.length);
  for (const b of follow(callersNow, Math.min(2, room))) {
    const opp = [...inPot, ...b.who.map(([i, r]) => asCaller(later[i], r))];
    fold += b.p * settleFold(opp, [...rest(new Set(b.who.map(([i]) => i))), ...idle]);
  }

  // an answer nobody measured in this population: no price
  if (unread) return null;

  // ---- how sure, asked only of a fold (a call stands): the measured range's error on the equity, times what the pot is worth
  const gap = call - fold;
  let error = 0;
  if (gap <= 0) {
    const others = [
      ...later.map((p) => p.total - p.bet),
      ...idle,
      ...inPot.map((o) => o.total - o.put),
    ];
    const winnable = s.pot - inPot.reduce((a, o) => a + Math.max(0, o.put - heroPut), 0);
    error =
      equitySe *
      Math.abs(
        value(s.heroTotal - s.heroBet + winnable, others) - value(s.heroTotal - heroPut, others)
      );
  }
  return {
    call,
    fold,
    error,
    verdict: gap > 0 ? 'call' : 'fold',
    clear: Math.abs(gap) > ALL_IN_CALL_CLEAR_SE * error,
    equity,
    overCalled,
    work: shortOpenJamPrizeWork() - spent,
  };
}
