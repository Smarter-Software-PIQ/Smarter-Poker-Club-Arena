/**
 * A CALL OF AN ALL IN, FOLDED ONLY WHERE THE FOLD HOLDS FOR PEOPLE AND FOR HORSES
 * (holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses, default OFF; PLO lead-27 worker people27, 2026-12-26). The
 * successor of holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls: the same price (HorseHoldemTournamentAllInCallPrize.ts,
 * one implementation), read twice.
 *
 * WHY (docs/horse-root-causes.d/the-all-in-call-price-pooled-people-and-horses.md). The predecessor's two tables pool people
 * and Horses, 99.7% and about 95% Horses. People answer a cheap all in far less often (0.43 against 0.97 under 3 big blinds),
 * and re-jam far wider (A9o has 0.51 against people's shown re-jams at 10 big blinds or less, 0.32 against the Horses'). A
 * people table for every opponent would be as wrong the other way: nearly every opponent is a Horse.
 *
 * WHAT. The spot is priced once with the Horses' own tables and once with people's own tables. An answer that puts chips in
 * becomes a fold only where BOTH prices say fold, each by more than one standard error of the range it read, and so do the two
 * mixed pots (one population's all in, the other's players behind). One rule for every
 * opponent: nothing here, and nothing that calls it, knows or asks who is a person. Where a population's cell is not measured
 * the next broader cell of the SAME population is read; where none is, there is no price and the answer stands. It never
 * makes a call, a raise or an all in. Pure: no clock, no random draw, no identity, no unshown card.
 * PLAYERS BEHIND: all of them, up to three opponents, as the one price reads them (priceAllInCallOnPrize), at each population's
 * own measured rates, and in the two mixed pots at the other population's.
 */
import {
  holdemClassComboCount,
  HOLDEM_CLASSES,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import {
  allInCallField,
  priceAllInCallWithReads,
  type AllInAnswerRole,
  type AllInCallPrice,
  type AllInCallReads,
  type AllInCallSpot,
} from './HorseHoldemTournamentAllInCallPrize.js';
import type { JamRole } from './HorseHoldemTournamentExactHead.js';
import {
  ALL_IN_ANSWERS_HORSES,
  ALL_IN_ANSWERS_HORSES_ADD_EDGES,
  ALL_IN_CALLED_SHARE_HORSES,
} from './HorseHoldemTournamentAllInAnswersHorses.data.js';
import {
  ALL_IN_ANSWERS_PEOPLE,
  ALL_IN_ANSWERS_PEOPLE_ADD_EDGES,
  ALL_IN_CALLED_SHARE_PEOPLE,
} from './HorseHoldemTournamentAllInAnswersPeople.data.js';
import { ALL_IN_RANGES_HORSES } from './HorseHoldemTournamentAllInRangesHorses.data.js';
import { ALL_IN_RANGES_PEOPLE } from './HorseHoldemTournamentAllInRangesPeople.data.js';

interface AnswerCells {
  readonly cells: Readonly<Record<string, { readonly rate: number }>>;
  readonly edges: readonly number[];
}
interface RangeCell {
  readonly shares: readonly number[];
  readonly eq: readonly number[];
  readonly se: readonly number[];
}
const ANSWERS = {
  people: { cells: ALL_IN_ANSWERS_PEOPLE, edges: ALL_IN_ANSWERS_PEOPLE_ADD_EDGES },
  horses: { cells: ALL_IN_ANSWERS_HORSES, edges: ALL_IN_ANSWERS_HORSES_ADD_EDGES },
} satisfies Record<string, AnswerCells>;
export type AllInPopulation = keyof typeof ANSWERS;
const HORSE_POPULATION = Object.keys(ANSWERS)[1] as AllInPopulation;

/** How often a player of ONE population continues against an all in that `callers` have called: its narrowest measured cell. */
export function allInAnswerOf(
  population: AllInPopulation,
  callers: number,
  kind: 'first' | 'over',
  role: AllInAnswerRole,
  addBB: number,
  behindBB: number
): { rate: number; cell: string } | null {
  const { cells, edges } = ANSWERS[population];
  const nc = Math.max(0, Math.min(2, callers));
  let a = edges.findIndex((e) => addBB < e);
  if (a < 0) a = edges.length;
  const share = addBB >= behindBB - 1e-9 ? 'c' : addBB / behindBB >= 0.5 ? 'h' : 'l';
  for (const cell of [
    `${nc}|${kind}|${role}|${a}|${share}`,
    `${nc}|${kind}|${role}|${a}`,
    `${nc}|*|${role}|${a}`,
    `${nc}|*|*|${a}`,
    `${nc}`,
  ]) {
    const c = cells[cell];
    if (c !== undefined) return { rate: c.rate, cell };
  }
  return null;
}

/** The measured range cell of an all in, of ONE population: role, depth and players behind, then role and depth, then role. */
export function allInRangeCellOf(
  population: AllInPopulation,
  role: JamRole,
  depthBB: number,
  behind: number
): string | null {
  if (!(depthBB > 0) || !Number.isFinite(depthBB)) return null;
  const table: Readonly<Record<string, RangeCell>> =
    population === 'people' ? ALL_IN_RANGES_PEOPLE : ALL_IN_RANGES_HORSES;
  const d = depthBB <= 10 ? 0 : depthBB <= 15 ? 1 : 2;
  if (role === 'open' && !(behind >= 1)) return null;
  const nb = behind <= 1 ? 1 : behind === 2 ? 2 : 3;
  for (const cell of [...(role === 'open' ? [`open|${d}|${nb}`] : []), `${role}|${d}`, role])
    if (table[cell] !== undefined) return cell;
  return null;
}

function rangeOf(cell: RangeCell | undefined): HoldemClassRange | null {
  if (cell === undefined || cell.shares.length !== 169) return null;
  const out = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    out[i] = cell.shares[i] / holdemClassComboCount(HOLDEM_CLASSES[i]);
    max = Math.max(max, out[i]);
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) out[i] /= max;
  return out;
}

function readsOf(
  population: AllInPopulation,
  ranges: Readonly<Record<string, RangeCell>>,
  called: Readonly<Record<string, { readonly rate: number }>>
): AllInCallReads {
  return {
    answer: (callers, kind, role, addBB, behindBB) =>
      allInAnswerOf(population, callers, kind, role, addBB, behindBB)?.rate ?? null,
    jam: (role, depthBB, behind, heroClass) => {
      const cell = allInRangeCellOf(population, role, depthBB, behind);
      if (cell === null) return null;
      const equity = ranges[cell].eq[heroClass];
      const se = ranges[cell].se[heroClass];
      return equity > 0 && equity < 1 && se >= 0 ? { cell, equity, se } : null;
    },
    range: (cell) => rangeOf(ranges[cell]),
    calledShare: (kind) => called[kind]?.rate ?? null,
  };
}
/** Each population's own reads. No cell of one is ever read in the other's price. */
export const ALL_IN_CALL_READS: Readonly<Record<AllInPopulation, AllInCallReads>> = {
  people: readsOf('people', ALL_IN_RANGES_PEOPLE, ALL_IN_CALLED_SHARE_PEOPLE),
  horses: readsOf(HORSE_POPULATION, ALL_IN_RANGES_HORSES, ALL_IN_CALLED_SHARE_HORSES),
};

/** A real pot can be mixed: one population's all in answered by the other's players behind. */
const mixed = (range: AllInCallReads, answers: AllInCallReads): AllInCallReads => ({
  jam: range.jam,
  range: range.range,
  answer: answers.answer,
  calledShare: range.calledShare,
});
export const ALL_IN_CALL_MIXED_READS: readonly AllInCallReads[] = [
  mixed(ALL_IN_CALL_READS.horses, ALL_IN_CALL_READS.people),
  mixed(ALL_IN_CALL_READS.people, ALL_IN_CALL_READS.horses),
];

export interface AllInCallBothPrice {
  readonly horses: AllInCallPrice;
  /** null: not asked, because the Horses' price already lets the answer stand */
  readonly people: AllInCallPrice | null;
  /** the two mixed pots; empty: not asked, because one of the two above already lets the answer stand */
  readonly mixed: readonly AllInCallPrice[];
  readonly verdict: 'stands' | 'fold';
}
const says = (p: AllInCallPrice): boolean => p.verdict === 'fold' && p.clear;

/** The four prices of one spot (each population's range with each population's answers); a fold needs all four. Null: a population's price cannot be had (the answer stands). */
export function priceAllInCallForBoth(s: AllInCallSpot): AllInCallBothPrice | null {
  if (!(s.heroTotal > 0)) return null;
  const field = allInCallField(s);
  const horses = priceAllInCallWithReads(s, ALL_IN_CALL_READS.horses, field);
  if (horses === null) return null;
  if (!says(horses)) return { horses, people: null, mixed: [], verdict: 'stands' };
  const people = priceAllInCallWithReads(s, ALL_IN_CALL_READS.people, field);
  if (people === null) return null;
  if (!says(people)) return { horses, people, mixed: [], verdict: 'stands' };
  const both: AllInCallPrice[] = [];
  for (const reads of ALL_IN_CALL_MIXED_READS) {
    const p = priceAllInCallWithReads(s, reads, field);
    if (p === null) return null;
    both.push(p);
  }
  return { horses, people, mixed: both, verdict: both.every(says) ? 'fold' : 'stands' };
}
