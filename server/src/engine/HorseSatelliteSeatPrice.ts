/**
 * SATELLITE SEAT PRICE (satelliteShortStackAllInIsPricedOnSeatProbability, default OFF; PLO lead-24 worker satshort24,
 * 2026-12-21; owner order Dec 21 11:38 AM: the shorter Horse stacks must understand the value and position they are in, how
 * important it is to finish in the money, and protect their stack; standing rulings: no blanket rule, not passive, every
 * answer priced from cards, stacks, price and the prize structure).
 *
 * WHY. In a satellite every seat is worth the same, so chips are worth only the seat they bring. No option that is on prices
 * a satellite all-in on seats: the open jam and the call of a lone jam answer from chip push/fold tables. Measured on the 264
 * No Limit Hold'em satellites of Dec 4-21 (lane satshort24/STEP1.md), with at most six busts to go, a stack that would get a
 * seat by folding loses 0.087 +/- 0.006 of a seat per open shove at 15 bb or less (n 1,166) and 0.060 +/- 0.005 per call of
 * an all-in (n 1,159). The earlier seat-equity options drew a finishing order at random on the stacks above a blind runway:
 * slow, and a stack under the runway was worth nothing, so it told a stack that had to gamble to fold.
 *
 * WHAT. The chance of a seat, in closed form (no draw, no field cap, the same answer in any order of the stacks). With n
 * seats still to win, d = players left minus n, and every stack in mean stacks:
 *     P(i) = 1 / (1 + c * e(i)^-b),   b = 1 + spread * (n - 1),
 *     e(i) = stack(i) + share * (n - 1) * d^power + timing * orbit * (hands until his next big blind / dealt - 1/2),
 * orbit = the blinds and antes of one orbit at the level in force when that big blind arrives (the level clock), and c the
 * one number that makes the chances add up to the seats. So the field, who is shorter, how many must still bust and what
 * waiting costs are all in the price. The left-over cash place adds its share of a seat times the chance of finishing
 * exactly one place short. Four numbers, fitted on real seat outcomes (server/scripts/satellite-seat-price-fit):
 * SATELLITE_SEAT_PRICE_FIT. How often a player calls a first-in jam in a satellite, first or behind a caller, by blind and
 * depth, is measured there too (SATELLITE_JAM_FIRST_CALL / _OVER_CALL).
 *
 * Pure: public stacks, seats, blinds and the clock; it does not know who a player is.
 */

import {
  SATELLITE_JAM_ANSWER_EDGES,
  SATELLITE_JAM_FIRST_CALL,
  SATELLITE_JAM_OVER_CALL,
  SATELLITE_SEAT_PRICE_FIT,
} from './HorseSatelliteSeatPrice.data.js';

/** The seconds one dealt hand takes in a satellite (measured mean, hands of Dec 4-21): turns the level clock into hands. */
export const SATELLITE_SEAT_PRICE_HAND_SECONDS = 43;
/** Seats: a difference smaller than this is inside the price's own error, and the decision keeps the answer it had. */
export const SATELLITE_SEAT_PRICE_CLOSE = 0.005;
/** The least chips (as a share of the mean stack) a live stack is read at. */
const LEAST_STACK_SHARE = 0.002;

export interface SatelliteSeatPriceField {
  /** every player still in: chips (0 = busted in this outcome) */
  stacks: readonly number[];
  /** per player, chips added for the timing of his next big blind (blindTimingChips); 0 where it is not known */
  timing: readonly number[];
  /** the seats still to be won */
  seats: number;
  /** the left-over cash place as a share of one seat (0: none) */
  leftOverShare: number;
}

/** g * orbit * (hands until the next big blind / players dealt - 1/2), in chips. */
export function blindTimingChips(args: {
  handsUntilBigBlind: number;
  dealt: number;
  orbitChips: number;
  nextOrbitChips: number;
  /** hands left at this level (Infinity: unknown or no clock) */
  handsLeftAtLevel: number;
}): number {
  if (!(args.dealt >= 2) || !(args.orbitChips > 0)) return 0;
  const share = Math.max(0, Math.min(1, args.handsUntilBigBlind / args.dealt));
  const orbit =
    args.handsUntilBigBlind >= args.handsLeftAtLevel && args.nextOrbitChips > 0
      ? args.nextOrbitChips
      : args.orbitChips;
  return SATELLITE_SEAT_PRICE_FIT.blindTiming * orbit * (share - 0.5);
}

/** The chance that player `hero` finishes in the first `places` places (the closed form above). */
function placeChance(
  effective: readonly number[],
  sorted: Float64Array,
  hero: number,
  places: number
): number {
  if (sorted.length <= places) return 1;
  if (places <= 0) return 0;
  // sum over the live stacks of 1 / (1 + exp(x) * w) = places, decreasing in x: Newton steps kept inside a bracket, a
  // halving where a step leaves it
  let lo = -90;
  let hi = 90;
  let x = 0;
  for (let s = 0; s < 80; s++) {
    const c = Math.exp(x);
    let sum = 0;
    let slope = 0;
    for (let i = 0; i < sorted.length; i++) {
      const p = 1 / (1 + c * sorted[i]);
      sum += p;
      slope += p * (1 - p);
    }
    if (sum > places) lo = x;
    else hi = x;
    let to = slope > 0 ? x + (sum - places) / slope : Number.NaN;
    if (!(to > lo && to < hi)) to = (lo + hi) / 2;
    const step = Math.abs(to - x);
    x = to;
    if (step < 1e-10) break;
  }
  return 1 / (1 + Math.exp(x) * effective[hero]);
}

/** Hero's expected award in seats (a seat is 1), or null where the field cannot be read. */
export function satelliteSeatValue(field: SatelliteSeatPriceField, hero: number): number | null {
  const { stacks, timing, seats, leftOverShare } = field;
  const n = stacks.length;
  if (!(seats >= 1) || hero < 0 || hero >= n || timing.length !== n) return null;
  let live = 0;
  let chips = 0;
  for (const s of stacks) {
    if (!Number.isFinite(s)) return null;
    if (s > 0) {
      live++;
      chips += s;
    }
  }
  const left = Number.isFinite(leftOverShare) && leftOverShare > 0 ? Math.min(1, leftOverShare) : 0;
  // a bust finishes one place below everyone still in
  if (!(stacks[hero] > 0)) return live < seats ? 1 : live === seats ? left : 0;
  if (live <= seats) return 1;
  const mean = chips / live;
  const f = SATELLITE_SEAT_PRICE_FIT;
  const w = new Array<number>(n).fill(0);
  const sorted = new Float64Array(live);
  const power = 1 + f.spread * (seats - 1);
  const offset = f.meanStackShare * (seats - 1) * Math.pow(live - seats, f.bustsPower);
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (!(stacks[i] > 0)) continue;
    const t = Number.isFinite(timing[i]) ? timing[i] : 0;
    const e = Math.max(LEAST_STACK_SHARE, (stacks[i] + t) / mean + offset);
    w[i] = Math.pow(e, -power);
    sorted[k++] = w[i];
  }
  // ascending, so the sums below do not depend on the order of the field (an insertion sort: a field is short)
  for (let i = 1; i < live; i++) {
    const v = sorted[i];
    let j = i - 1;
    for (; j >= 0 && sorted[j] > v; j--) sorted[j + 1] = sorted[j];
    sorted[j + 1] = v;
  }
  const p = placeChance(w, sorted, hero, seats);
  if (!(left > 0)) return p;
  // the left-over place: one more place; its offset is read at the seats' own distance (the busts still to come)
  return p + left * Math.max(0, placeChance(w, sorted, hero, seats + 1) - p);
}

/** One way an all-in can end, with its chance: the field's chips after it (hero's slot included). */
export interface SatelliteOutcome {
  chance: number;
  value: number;
}
export function expectedSeats(outcomes: readonly SatelliteOutcome[]): number | null {
  let v = 0;
  let m = 0;
  for (const o of outcomes) {
    if (!(o.chance > 0)) continue;
    if (!Number.isFinite(o.value)) return null;
    v += o.chance * o.value;
    m += o.chance;
  }
  return m > 0 ? v / m : null;
}

export type SatelliteJamAnswerRole = 'bb' | 'sb' | 'open';
/** The measured chance that a player answers a first-in jam with a call: first to call, or behind a caller. */
export function satelliteJamCall(
  role: SatelliteJamAnswerRole,
  effectiveBB: number,
  behindACaller: boolean
): number {
  let k = 0;
  while (k < SATELLITE_JAM_ANSWER_EDGES.length && effectiveBB > SATELLITE_JAM_ANSWER_EDGES[k]) k++;
  return (behindACaller ? SATELLITE_JAM_OVER_CALL : SATELLITE_JAM_FIRST_CALL)[role][k];
}
