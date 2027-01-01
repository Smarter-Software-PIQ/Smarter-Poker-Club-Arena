/**
 * THE FIRST CALL OF A FIRST-IN ALL IN, PRICED WITH THE PLAYERS STILL BEHIND
 * (holdemTournamentColdCallPricesThePlayersBehind, default OFF; PLO lead-24 worker coldcall24, 2026-12-22).
 *
 * WHY (docs/horse-root-causes.d/the-first-caller-table-priced-the-jammer-alone.md). A lone first-in all in is answered by the
 * chip Nash table of the FIRST caller: his hand against the jammer, the hand over when he calls. With two or more players
 * still to act somebody else comes in 55 to 67% of the time, and the marginal calls that table makes lose about 0.7 big blinds
 * each, with entry open or closed.
 *
 * WHAT. The chips the call is worth against folding (fold = 0), over everything the players behind can do, in the order they act:
 *  - each folds, calls (flat, or all in for no more than the level) or moves over the all in, at the measured rates of a player
 *    who faces a CALLED all in: callers so far, role, chips to add, his stack share (COLD_CALL_ANSWERS);
 *  - a move over it: the hand goes on between the Horse (if it has chips left, the better of giving up the call and calling the
 *    rest; else all in already), the jammer, any caller already all in, and him; callers with chips left give theirs up;
 *  - side pots layer by layer: the Horse's share of a layer it contests with one player is its class equity against his range,
 *    with two or three the computed multiway table; dead money, blinds and antes are in the first layer;
 *  - a head the Horse wins by knocking a player out (chips, from the caller of this function) is added at the chance it wins the
 *    layer that covers him.
 * PLAYERS BEHIND: all of them in turn, up to three opponents, calls and moves over the all in at measured rates.
 * The all in is read from the measured hand classes of first-in all ins by players behind and size (COLD_CALL_JAMS). The error
 * is the ranges' own standard error and the answers' own, together. Pure: no clock, no random draw, no identity, no unshown card.
 */
import type { Card } from '../types.js';
import {
  HOLDEM_CLASSES,
  holdemClassOf,
  holdemTopRange,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import { ocMultiwayShare } from './HorseHoldemTournamentShortStackReshoveOverCalls.js';
import {
  COLD_CALL_ADD_EDGES,
  COLD_CALL_ANSWERS,
  COLD_CALL_JAMS,
  COLD_CALL_JAM_MAX_BEHIND,
  COLD_CALL_JAM_SIZE_EDGES,
  type ColdCallAnswerCell,
} from './HorseHoldemTournamentColdCallBehind.data.js';

/** The multiway table holds the Horse against at most three opponents: a further answer is counted as a fold. */
export const COLD_CALL_MAX_OPPONENTS = 3;
/** A way of answering less likely than this is not followed (its weight goes to the ones that are). */
export const COLD_CALL_MIN_BRANCH = 0.002;
/** The call is given up only where it is worth less than folding by more than this many standard errors. */
export const COLD_CALL_CLEAR_SE = 1;

export type ColdCallRole = 'open' | 'sb' | 'bb';
const bucket = (x: number, edges: readonly number[]): number => {
  for (let i = 0; i < edges.length; i++) if (x < edges[i]) return i;
  return edges.length;
};
const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

/** An answer table: COLD_CALL_ANSWERS (v1, one table for every event), or one kind of event's own table
 *  (HorseHoldemTournamentColdCallBehindByEventKind.data.ts; holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent). */
export type ColdCallAnswerTable = Readonly<Record<string, ColdCallAnswerCell>>;
export interface ColdCallAnswer {
  call: number;
  callSe: number;
  shove: number;
  shoveSe: number;
  callBand: number;
  shoveBand: number;
  cell: string;
}
/** What a player does facing the all in called `callers` times: the most specific kept cell, a missing band from the next. */
export function coldCallAnswer(
  callers: number,
  role: ColdCallRole,
  addBB: number,
  stackBB: number,
  table: ColdCallAnswerTable = COLD_CALL_ANSWERS
): ColdCallAnswer {
  const nc = callers >= 2 ? 2 : 1;
  const e = bucket(addBB, COLD_CALL_ADD_EDGES);
  const share = addBB >= stackBB - 1e-6 ? 'c' : addBB / stackBB >= 0.5 ? 'h' : 'l';
  const keys = [`${nc}|${role}|${e}|${share}`, `${nc}|${role}|${e}`, `*|${role}|${e}`, `*|*|${e}`];
  const cells = keys.filter((k) => table[k] !== undefined);
  if (cells.length === 0) throw new Error('cold call: no answer cell');
  const [call, callSe, shove, shoveSe] = table[cells[0]];
  const band = (part: 4 | 5, rate: number): number => {
    for (const k of cells) {
      const b = table[k][part];
      if (b !== null) return b;
    }
    return Math.max(rate, 0.02);
  };
  return {
    call,
    callSe,
    // a player the level puts all in cannot move over it
    shove: share === 'c' ? 0 : shove,
    shoveSe: share === 'c' ? 0 : shoveSe,
    callBand: band(4, call),
    shoveBand: band(5, shove),
    cell: cells[0],
  };
}

const jamHeld = new Map<string, HoldemClassRange>();
const topHeld = new Map<number, HoldemClassRange>();
/** The measured hand classes of a first-in all in: its own cell, the players behind alone, all. */
export function coldCallJam(
  behind: number,
  sizeBB: number
): { cell: string; range: HoldemClassRange; band: number; eqSe: number } {
  const b = Math.max(1, Math.min(COLD_CALL_JAM_MAX_BEHIND, behind));
  const cell = [`${b}|${bucket(sizeBB, COLD_CALL_JAM_SIZE_EDGES)}`, `${b}`, '*'].find(
    (k) => COLD_CALL_JAMS[k] !== undefined
  );
  if (cell === undefined) throw new Error('cold call: no all-in cell');
  const [digits, eqSe, band] = COLD_CALL_JAMS[cell];
  let range = jamHeld.get(cell);
  if (range === undefined) {
    range = Float64Array.from(digits, (d) => parseInt(d, 36) / 35);
    if (range.length !== HOLDEM_CLASSES.length) throw new Error(`cold call: all-in cell ${cell}`);
    jamHeld.set(cell, range);
  }
  return { cell, range, band, eqSe };
}
/** The top of all hands whose mean place is the band's (a band is a table number: at most one entry per cell). */
function topOf(band: number): HoldemClassRange {
  const t = clamp01(band);
  let range = topHeld.get(t);
  if (range === undefined) {
    range = holdemTopRange(t);
    topHeld.set(t, range);
  }
  return range;
}

export interface ColdCallPlayer {
  /** chips now: behind plus this street's bet */
  total: number;
  bet: number;
  role: ColdCallRole;
  /** the head the Horse wins by knocking him out, chips (0: none, or not covered) */
  head: number;
}
export interface ColdCallSpot {
  hero: readonly Card[];
  heroTotal: number;
  heroBet: number;
  bigBlind: number;
  /** the whole pot now (dead money, antes and every bet in it) */
  pot: number;
  /** the all in: his chips (all in the pot), the players who could still act behind him when he made it, his head */
  jam: { total: number; behind: number; head: number };
  /** in the order they act */
  behind: readonly ColdCallPlayer[];
}
export interface ColdCallPrice {
  /** chips the call is worth against folding */
  ev: number;
  /** the same with nobody behind (what the first-caller table prices) */
  alone: number;
  error: number;
  /** the chance that somebody behind comes in */
  entered: number;
  /** ev < 0 by more than COLD_CALL_CLEAR_SE errors */
  folds: boolean;
  jamCell: string;
}

interface In {
  put: number;
  total: number;
  share: number;
  band: number;
  head: number;
}

/** The value of the call at the measured answers times `rate` plus `se` standard errors (both parts), the equities as read. */
function valueOf(
  s: ColdCallSpot,
  heroClass: number,
  jammer: In,
  answers: (callers: number, p: ColdCallPlayer, addBB: number) => ColdCallAnswer,
  rate: number,
  se: number
): { ev: number; entered: number } {
  const level = s.jam.total;
  const shares = new Map<number, number>();
  const against = (band: number): number => {
    let v = shares.get(band);
    if (v === undefined) {
      v = equityVsRange(s.hero, topOf(band)) ?? 0.5;
      shares.set(band, v);
    }
    return v;
  };
  // chips from now on with the Horse in for `heroPut` against `opp`; what others put in is dead money of the first layer
  const settle = (heroPut: number, opp: readonly In[], pot: number): number => {
    const levels = [...new Set([heroPut, ...opp.map((o) => o.put)])]
      .filter((x) => x <= heroPut + 1e-9)
      .sort((a, b) => a - b);
    let v = -(heroPut - s.heroBet);
    let prev = 0;
    let first = pot - s.heroBet - opp.reduce((a, o) => a + o.put, 0);
    for (const lv of levels) {
      const inIt = opp.filter((o) => o.put >= lv - 1e-9);
      const size = (lv - prev) * (inIt.length + 1) + first;
      const share =
        inIt.length === 0
          ? 1
          : inIt.length === 1
            ? inIt[0].share
            : ocMultiwayShare(
                heroClass,
                inIt.map((o) => o.band)
              );
      v += share * size;
      for (const o of inIt)
        if (o.head > 0 && o.total <= lv + 1e-9 && o.total > prev + 1e-9) v += share * o.head;
      prev = lv;
      first = 0;
    }
    return v;
  };
  const heroPut = Math.min(s.heroTotal, level);
  let ev = 0;
  let mass = 0;
  let entered = 0;
  const walk = (i: number, p: number, opp: In[], pot: number): void => {
    if (p < COLD_CALL_MIN_BRANCH) return;
    if (i === s.behind.length || opp.length >= COLD_CALL_MAX_OPPONENTS) {
      ev += p * settle(heroPut, opp, pot);
      mass += p;
      if (opp.length > 1) entered += p;
      return;
    }
    const b = s.behind[i];
    const add = Math.min(b.total, level) - b.bet;
    if (!(add > 0)) {
      walk(i + 1, p, opp, pot);
      return;
    }
    const a = answers(opp.length, b, add / s.bigBlind);
    let call = clamp01((a.call + se * a.callSe) * rate);
    let shove = clamp01((a.shove + se * a.shoveSe) * rate);
    if (call + shove > 1) {
      call /= call + shove;
      shove = 1 - call;
    }
    walk(i + 1, p * (1 - call - shove), opp, pot);
    if (call > 0) {
      const put = Math.min(b.total, level);
      walk(
        i + 1,
        p * call,
        [
          ...opp,
          { put, total: b.total, share: against(a.callBand), band: a.callBand, head: b.head },
        ],
        pot + put - b.bet
      );
    }
    if (p * shove >= COLD_CALL_MIN_BRANCH) {
      // he moves over the all in: callers with chips left give theirs up, the others stay
      const over: In = {
        put: b.total,
        total: b.total,
        share: against(a.shoveBand),
        band: a.shoveBand,
        head: b.head,
      };
      const stay = opp.filter((o) => o.total <= o.put + 1e-9);
      const all = [...stay, over];
      let v: number;
      if (s.heroTotal <= level + 1e-9) v = settle(heroPut, all, pot + b.total - b.bet);
      else {
        const put = Math.min(s.heroTotal, b.total);
        // what he put in above the Horse's chips goes back to him: it is in no layer of the Horse
        v = Math.max(-(heroPut - s.heroBet), settle(put, all, pot + b.total - b.bet));
      }
      ev += p * shove * v;
      mass += p * shove;
      entered += p * shove;
    }
  };
  walk(0, 1, [jammer], s.pot);
  return { ev: ev / mass, entered: entered / mass };
}

/** The price of the first call, or null on a degenerate spot. `rate` scales every answer behind (1 = as measured; the option
 *  also asks at COLD_CALL_BEHIND_RATE_MARGIN, HorseLogic). */
export function priceColdCall(
  s: ColdCallSpot,
  rate = 1,
  table: ColdCallAnswerTable = COLD_CALL_ANSWERS
): ColdCallPrice | null {
  const bb = s.bigBlind;
  if (!(bb > 0) || s.hero.length !== 2 || !(s.pot > 0) || !(s.heroTotal > s.heroBet)) return null;
  if (!(s.jam.total > s.heroBet) || !(s.jam.behind >= 1)) return null;
  const cls = holdemClassOf(s.hero[0], s.hero[1]);
  const heroClass = cls ? HOLDEM_CLASSES.indexOf(cls) : -1;
  if (heroClass < 0) return null;
  const jam = coldCallJam(s.jam.behind, s.jam.total / bb);
  const equity = equityVsRange(s.hero, jam.range);
  if (equity === null) return null;
  const jammer: In = {
    put: s.jam.total,
    total: s.jam.total,
    share: equity,
    band: jam.band,
    head: s.jam.head,
  };
  const held = new Map<string, ColdCallAnswer>();
  const answers = (callers: number, p: ColdCallPlayer, addBB: number): ColdCallAnswer => {
    const key = `${callers}|${p.role}|${addBB}|${p.total}`;
    let a = held.get(key);
    if (a === undefined) {
      a = coldCallAnswer(callers, p.role, addBB, (p.total - p.bet) / bb, table);
      held.set(key, a);
    }
    return a;
  };
  const { ev, entered } = valueOf(s, heroClass, jammer, answers, rate, 0);
  const heroPut = Math.min(s.heroTotal, s.jam.total);
  const winnable = s.pot + heroPut - s.heroBet - Math.max(0, s.jam.total - heroPut);
  const alone = equity * (winnable + s.jam.head) - (heroPut - s.heroBet);
  let error = 0;
  if (ev < 0) {
    // the range's own error on the chips at stake, and every answer behind one standard error lower together
    const byRange = jam.eqSe * winnable;
    const byAnswers = valueOf(s, heroClass, jammer, answers, rate, -1).ev - ev;
    error = Math.hypot(byRange, byAnswers);
  }
  return {
    ev,
    alone,
    error,
    entered,
    folds: ev < -COLD_CALL_CLEAR_SE * error && ev < 0,
    jamCell: jam.cell,
  };
}
