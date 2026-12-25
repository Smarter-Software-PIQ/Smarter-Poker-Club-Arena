/**
 * WHAT A HEADS-UP NLH CASH RIVER FIRST BET IS NOW: PEOPLE'S RECENT RIVER BETS, EACH PERSON COUNTED ONCE (PLO lead-24
 * worker holdemfb24, 2026-12-21). Read by holdemRiverFacingBetPriorIsRecentPeopleMeasured (default OFF).
 *
 * WHY. The live holdemRiverFacingBetPriorIsPeopleMeasured prices on HorseHoldemFacingBetPeoplePriorTables.json, people's
 * shown river first bets of 2026-10-22 .. 2026-11-27. On 2026-12-07 .. 12-21 that table had drifted in 55 of 111
 * judgeable cells (chance about 6): people's called cash river first bets were 0.64 not-top (55 bets, 23 people)
 * against 0.38 stored (144 bets, 40 people). Measured (holdemfb24 LOG): the move is WHO is betting, not the same people
 * playing differently. Only 5 people bet in both windows (9% of the recent bets); the recent window with those 5 held
 * at their old rate reads 0.62; the stored window's largest bettor (30 bets, 21% of its cash cells, 0.13 not-top: a
 * value bettor) did not play the recent one. A fixed-window table is a picture of the crowd that played it.
 *
 * WHAT. The same chain and the same arithmetic as the live prior (HorseHoldemFacingBetPeoplePrior.ts, imported, not
 * edited), with three differences in the population cells only:
 *  1. the cells come from HorseHoldemFacingBetPeoplePriorRecentTables.json, refitted on a ROLLING window by the
 *     repository fit (scripts/ops/horse-measured-table-refit.mjs --table holdem-facing-bet-people-prior-recent
 *     --rolling-days 14; the fit script's --each-person-once);
 *  2. each person counted once: a cell is the mean of its bettors' own region shares, and its count is its people, so
 *     a heavy bettor is one unit and the 20 pseudo-units of each shrink step stand against people, not bets;
 *  3. a river cell is read only with at least HOLDEM_FACING_BET_RECENT_MIN_PEOPLE people and no person above
 *     HOLDEM_FACING_BET_RECENT_ONE_PERSON_MAX of its bets; otherwise its parent is read (size x line x pot -> size x
 *     line -> size, cash -> size, all formats -> the equilibrium anchor).
 * The bettor's own shown river bets are read exactly as the live prior reads them, against the live measured
 * between-bettor strength (HOLDEM_FACING_BET_OWN_PRIOR_BETS): the recent window alone shows no between-person spread
 * beyond chance (permutation p 0.32), so it does not set a new per-person weight.
 *
 * Public actions, shown cards and the Horse's own cards only. Pure; reads a frozen table; draws nothing from fastRandom.
 * One function for every bettor: nothing is keyed on an account, a name or a person/Horse flag.
 */
import {
  HOLDEM_FACING_BET_OWN_PRIOR_BETS,
  HOLDEM_FACING_BET_PRIOR_BETS,
  holdemFacingBetAnchor,
  holdemFacingBetSizeCell,
  type HoldemFacingBetLine,
  type HoldemFacingBetPot,
  type HoldemFacingBetRegions,
  type HoldemFacingBetShares,
} from './HorseHoldemFacingBetPeoplePrior.js';
import tables from './HorseHoldemFacingBetPeoplePriorRecentTables.json' with { type: 'json' };

const T = tables as unknown as {
  version: string;
  source: { from: string; to: string; betsUsed: number; bettors: number };
  regions: { from: readonly number[]; top: number; mucked: number };
  eachPersonOnce: boolean;
  cellPeople: Record<string, readonly [number, number]>;
  cells: Record<string, HoldemFacingBetRegions>;
};
export const HOLDEM_FACING_BET_RECENT_VERSION: string = T.version;
/** The window the table was fitted on (its first and last hand read). */
export const HOLDEM_FACING_BET_RECENT_WINDOW: { from: string; to: string } = {
  from: T.source.from,
  to: T.source.to,
};
/** A river cell is read only with at least this many people... */
export const HOLDEM_FACING_BET_RECENT_MIN_PEOPLE = 5;
/** ...and no person above this share of its bets. */
export const HOLDEM_FACING_BET_RECENT_ONE_PERSON_MAX = 0.3;

const R = T.regions.from.length;
const zeros = (): number[] => new Array<number>(R).fill(0);
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** Whether the reader uses this cell (enough people, no person dominating it). */
export function holdemFacingBetRecentCellUsable(key: string): boolean {
  const c = T.eachPersonOnce === true ? T.cellPeople?.[key] : undefined;
  if (!c || !T.cells[key]) return false;
  const [people, top] = c;
  return (
    fin(people) &&
    fin(top) &&
    people >= HOLDEM_FACING_BET_RECENT_MIN_PEOPLE &&
    top <= HOLDEM_FACING_BET_RECENT_ONE_PERSON_MAX
  );
}

function shrink(
  key: string,
  parent: HoldemFacingBetRegions
): { p: HoldemFacingBetRegions; n: number } {
  const k = HOLDEM_FACING_BET_PRIOR_BETS;
  const c = holdemFacingBetRecentCellUsable(key) ? (T.cells[key] as readonly number[]) : zeros();
  let n = 0;
  for (let i = 0; i < R; i++) n += c[i] as number;
  const p = zeros();
  for (let i = 0; i < R; i++) p[i] = ((c[i] as number) + k * (parent[i] as number)) / (n + k);
  return { p, n };
}

/** People's recent shares for a heads-up river first bet of `ratio` pots on this line in this pot type. */
export function holdemFacingBetRecentPeopleShares(
  ratio: number,
  line: HoldemFacingBetLine | null,
  pot: HoldemFacingBetPot | null
): HoldemFacingBetShares {
  const size = holdemFacingBetSizeCell(ratio);
  const any = shrink(`river|any|${size}|all|all`, holdemFacingBetAnchor(ratio));
  const cash = shrink(`river|cash|${size}|all|all`, any.p);
  let last = cash;
  if (line) {
    last = shrink(`river|cash|${size}|${line}|all`, cash.p);
    if (pot) last = shrink(`river|cash|${size}|${line}|${pot}`, last.p);
  }
  return { share: last.p, n: last.n + HOLDEM_FACING_BET_PRIOR_BETS };
}

const total = (c: readonly number[]): number => {
  let n = 0;
  for (let i = 0; i < R; i++) n += fin(c[i]) && (c[i] as number) > 0 ? (c[i] as number) : 0;
  return n;
};

/**
 * The shares of THIS bettor's heads-up river first bet of `ratio` pots: his own shown river bets of this line and size
 * against the live K_own pseudo-bets of people's RECENT cell (the live prior's rule, unchanged). No record: people's
 * recent cell with the margin of a bettor about whom nothing is known.
 */
export function holdemFacingBetRecentOwnShares(
  ratio: number,
  line: HoldemFacingBetLine,
  pot: HoldemFacingBetPot | null,
  record: readonly number[] | null | undefined
): HoldemFacingBetShares & { shown: number } {
  const people = holdemFacingBetRecentPeopleShares(ratio, line, pot);
  const k = HOLDEM_FACING_BET_OWN_PRIOR_BETS;
  const kEff = (k * people.n) / (k + people.n);
  const n = record ? total(record) : 0;
  if (!record || !(n > 0)) return { share: people.share, n: kEff, shown: 0 };
  const p = zeros();
  for (let i = 0; i < R; i++) {
    const v = fin(record[i]) && (record[i] as number) > 0 ? (record[i] as number) : 0;
    p[i] = (v + k * (people.share[i] as number)) / (n + k);
  }
  return { share: p, n: kEff + n, shown: n };
}
