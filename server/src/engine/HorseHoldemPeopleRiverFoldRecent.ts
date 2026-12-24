/**
 * THE RECENT CROWD'S RIVER FOLD BY POSITION (PLO lead-24 worker rivbluff24, 2026-12-22). Read by
 * holdemRiverBluffFoldIsPricedByPosition (default OFF).
 *
 * The live people multiplier (HorseHoldemPeopleRiverFold: line and size, answers of Oct 1 - Nov 26) times ONE ratio:
 * what the people of the last 14 days did against what that multiplier expected of the same bets, by the bettor's
 * position, then position and line, every person counted once
 * (HorseHoldemPeopleRiverFoldRecentTables.json, scripts/ops/holdem-people-river-fold-recent-fit.mjs).
 *
 * MIX-OF-PEOPLE TEST, applied again here on the recorded numbers of every cell: 10 or more people, nobody above 0.30 of
 * the answers, and actual minus expected beyond one standard error (each person one unit) on the same side with
 * everybody and without the most frequent person. A cell that fails is its parent: position and line -> position -> 1,
 * the live average. So a crowd too thin or too much one person's never moves a price.
 *
 * Public actions only; nothing is keyed on an account, a name or a person/Horse flag of the player being priced; pure;
 * no clock; no random draw.
 */
import tables from './HorseHoldemPeopleRiverFoldRecentTables.json' with { type: 'json' };
import type { HoldemPeopleRiverLine } from './HorseHoldemPeopleRiverFold.js';

export interface HoldemRiverRecentCell {
  people: number;
  answers: number;
  topShare: number | null;
  actual: number | null;
  expected: number | null;
  diff: number | null;
  se: number | null;
  diffNoTop: number | null;
  seNoTop: number | null;
  read: boolean;
  rho: number;
}
const T = tables as unknown as {
  version: string;
  source: { from: string; to: string };
  cells: Record<string, HoldemRiverRecentCell>;
};
export const HOLDEM_RIVER_RECENT_FOLD_VERSION: string = T.version;
export const HOLDEM_RIVER_RECENT_MIN_PEOPLE = 10;
export const HOLDEM_RIVER_RECENT_MAX_SHARE = 0.3;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/** The mix-of-people test of one cell. */
export function holdemRiverRecentCellReadable(c: HoldemRiverRecentCell | undefined): boolean {
  return (
    !!c &&
    c.people >= HOLDEM_RIVER_RECENT_MIN_PEOPLE &&
    fin(c.topShare) &&
    c.topShare <= HOLDEM_RIVER_RECENT_MAX_SHARE &&
    fin(c.diff) &&
    fin(c.se) &&
    fin(c.diffNoTop) &&
    fin(c.seNoTop) &&
    Math.abs(c.diff) > c.se &&
    Math.abs(c.diffNoTop) > c.seNoTop &&
    c.diff * c.diffNoTop > 0 &&
    fin(c.rho) &&
    c.rho > 0
  );
}

/** The ratio that moves the live people multiplier for a bet by a player in this position on this line (1: the live average). */
export function holdemPeopleRiverRecentRatio(
  inPosition: boolean,
  line: HoldemPeopleRiverLine | null,
  cells: Record<string, HoldemRiverRecentCell> = T.cells
): number {
  const position = inPosition ? 'ip' : 'oop';
  const fine = line ? cells[`river|${position}|${line}`] : undefined;
  if (holdemRiverRecentCellReadable(fine)) return (fine as HoldemRiverRecentCell).rho;
  const coarse = cells[`river|${position}`];
  return holdemRiverRecentCellReadable(coarse) ? (coarse as HoldemRiverRecentCell).rho : 1;
}
