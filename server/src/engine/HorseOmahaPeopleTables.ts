/**
 * THE OMAHA PEOPLE TABLES, ONE DOOR (option omahaPeopleTablesArePerPlayer, default OFF; PLO lead-16 worker people-tables
 * 2026-12-08; docs/horse-option-authority.d/omahaPeopleTablesArePerPlayer.md).
 *
 * WHY. Every live Omaha people table (the facing-bet bettor cells and their hidden, river pot type, turn pot type and turn
 * line splits; people's fold to an opening bet heads-up and multiway; people's fold to a raise) was fitted by tallying
 * SPOTS into a cell, so a person counted in proportion to how often he played: PLO5 cash is 80-93% one person, and
 * every PLO5 cell was 60-89% his. The price every other person was charged was his.
 *
 * WHAT. This module is the only place the engine imports those tables. Each reader asks it for its table; it hands
 * back the live (pooled) table, or, inside a decision the option is on for (HorseLogic.decide opens the frame for a
 * PLO4/PLO5 cash decision in the option's game scope), the table of the same shape fitted PER PLAYER (each person
 * counted once, scripts/ops/people-per-player-fit-lib.mjs; *.perPlayer.data.ts). The readers' arithmetic is unchanged:
 * only the data differs. With the option off nothing opens the frame and every reader reads the live table exactly as
 * before. Law thePeopleTablesAreFittedPerPlayer: no engine file but this one imports a table; inside the frame no read
 * returns a pooled table; every served per-player row has its top player <= 1/3 and top three <= 2/3 of its weight.
 * Pure data selection: no identity, no draw, no clock.
 *
 * THE FACING-BET FRAME (option omahaFacingBetTablesArePerPlayer, default OFF; PLO lead-16 worker people-calls
 * 2026-12-08; docs/horse-option-authority.d/omahaFacingBetTablesArePerPlayer.md). omahaPeopleTablesArePerPlayer's one
 * grade (#12996) failed in PLO5 because the per-player FOLD tables are lower than the pooled ones (river 0.7-1.1 pot
 * .636 vs .748) and the Horses stopped river bets that were profitable. This second frame kind serves the per-player
 * table ONLY on the call-pricing side: the tables the bettor-range and bluff-share reads use when a Horse faces a bet
 * (facing-bet bettor cells with their hidden, river pot type, turn pot type and turn line splits, the caller width and
 * the multiway continue cells). Every fold table that prices a HORSE bet (people's heads-up fold to an opening bet,
 * multiway river fold, fold to a raise) stays the live table inside it. HorseLogic.decide opens it only for a
 * PLO4/PLO5 cash postflop decision that faces a bet. Law theFacingBetTablesArePerPlayerOnlyWhenFacing.
 */
import { OMAHA_FACING_BET_PEOPLE_PRIOR_DATA } from './HorseOmahaFacingBetPeoplePrior.data.js';
import { OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaFacingBetPeoplePrior.perPlayer.data.js';
import { OMAHA_PEOPLE_PRIOR_HIDDEN_DATA } from './HorseOmahaPeoplePriorHidden.data.js';
import { OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER } from './HorseOmahaPeoplePriorHidden.perPlayer.data.js';
import { OMAHA_RIVER_POT_PRIOR_DATA } from './HorseOmahaRiverPotPrior.data.js';
import { OMAHA_RIVER_POT_PRIOR_PER_PLAYER } from './HorseOmahaRiverPotPrior.perPlayer.data.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_DATA,
  OMAHA_TURN_POT_PRIOR_DATA,
} from './HorseOmahaTurnPotPrior.data.js';
import {
  OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER,
  OMAHA_TURN_POT_PRIOR_PER_PLAYER,
} from './HorseOmahaTurnPotPrior.perPlayer.data.js';
import { OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA } from './HorseOmahaTurnLinePeoplePrior.data.js';
import { OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER } from './HorseOmahaTurnLinePeoplePrior.perPlayer.data.js';
import peopleFoldTables from './HorseOmahaPeopleFoldTables.json' with { type: 'json' };
import { OMAHA_PEOPLE_FOLD_PER_PLAYER } from './HorseOmahaPeopleFold.perPlayer.data.js';
import multiwayRiverFoldTables from './HorseOmahaMultiwayRiverFoldTables.json' with { type: 'json' };
import { OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER } from './HorseOmahaMultiwayRiverFold.perPlayer.data.js';
import { OMAHA_PEOPLE_RAISE_FOLD_CELLS } from './HorseOmahaPeopleRaiseFold.data.js';
import { OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS } from './HorseOmahaPeopleRaiseFold.perPlayer.data.js';

/** One answer-table cell (fold tables): answers, folds, raises, eq = summed equilibrium fold of the bets answered. */
export interface OmahaPeopleAnswerCell {
  n: number;
  fold: number;
  raise: number;
  eq: number;
}

/**
 * The frame of the decision being made: 'off' (every table live), 'all' (omahaPeopleTablesArePerPlayer: every table
 * per player) or 'facing' (omahaFacingBetTablesArePerPlayer: the call-pricing tables per player, the fold tables live).
 */
export type OmahaPeopleTablesFrame = 'off' | 'all' | 'facing';
let frame: OmahaPeopleTablesFrame = 'off';
/** Reads counted by kind while a probe is armed (the behaviour law's instrument; nothing else arms it). */
type Probe = { pooled: number; perPlayer: number; perPlayerFold: number; facingFrames: number };
let probe: Probe | null = null;
const count = (perPlayer: boolean, fold: boolean): boolean => {
  if (probe) {
    if (perPlayer) probe.perPlayer++;
    else probe.pooled++;
    if (perPlayer && fold) probe.perPlayerFold++;
  }
  return perPlayer;
};
/** A call-pricing table (the bettor's range and bluff share): per player in either frame. */
const mark = (): boolean => count(frame !== 'off', false);
/** A fold table that prices a Horse bet: per player only in the 'all' frame. */
const markFold = (): boolean => count(frame === 'all', true);

/** Whether the decision being made reads EVERY per-player table (omahaPeopleTablesArePerPlayer's frame is open). */
export function omahaPeopleTablesArePerPlayerNow(): boolean {
  return frame === 'all';
}

/** Whether the decision being made reads the per-player call-pricing tables only (the facing-bet frame is open). */
export function omahaFacingBetTablesArePerPlayerNow(): boolean {
  return frame === 'facing';
}

/** The frame of the decision being made. */
export function omahaPeopleTablesFrameNow(): OmahaPeopleTablesFrame {
  return frame;
}

/**
 * The decision faces a bet: a postflop street (flop, turn, river) with chips to call (the table's current bet over the
 * Horse's own bet this street). Public state only. The facing-bet frame opens only where this is true.
 */
export function omahaDecisionFacesABet(
  player: { bet?: unknown },
  gs: { stage?: unknown; currentBet?: unknown }
): boolean {
  const stage = String(gs.stage ?? '');
  if (stage !== 'flop' && stage !== 'turn' && stage !== 'river') return false;
  const toCall = Number(gs.currentBet ?? 0) - Number(player.bet ?? 0);
  return Number.isFinite(toCall) && toCall > 0;
}

const withFrame = <T>(next: OmahaPeopleTablesFrame, fn: () => T): T => {
  const previous = frame;
  frame = next;
  try {
    return fn();
  } finally {
    frame = previous;
  }
};

/** Run `fn` with the per-player frame open (on) or closed (off); the previous state is put back. */
export function withOmahaPeopleTablesPerPlayer<T>(on: boolean, fn: () => T): T {
  return withFrame(on ? 'all' : 'off', fn);
}

/** Run `fn` with the facing-bet frame open (on) or closed (off); the previous state is put back. */
export function withOmahaFacingBetTablesPerPlayer<T>(on: boolean, fn: () => T): T {
  if (on && probe) probe.facingFrames++;
  return withFrame(on ? 'facing' : 'off', fn);
}

/**
 * The law's instrument: count every table read made inside `fn`, by kind (pooled / per player; per-player reads of a
 * fold table that prices a Horse bet; facing-bet frames opened).
 */
export function countOmahaPeopleTableReads<T>(fn: () => T): {
  result: T;
  pooled: number;
  perPlayer: number;
  perPlayerFold: number;
  facingFrames: number;
} {
  const previous = probe;
  const counts: Probe = { pooled: 0, perPlayer: 0, perPlayerFold: 0, facingFrames: 0 };
  probe = counts;
  try {
    const result = fn();
    return { result, ...counts };
  } finally {
    probe = previous;
  }
}

export type OmahaFacingBetPeopleTable = typeof OMAHA_FACING_BET_PEOPLE_PRIOR_DATA;
export type OmahaPeoplePriorHiddenTable = typeof OMAHA_PEOPLE_PRIOR_HIDDEN_DATA;
export type OmahaRiverPotTable = typeof OMAHA_RIVER_POT_PRIOR_DATA;
export type OmahaTurnPotTable = typeof OMAHA_TURN_POT_PRIOR_DATA;
export type OmahaTurnPotPairedRiverTable = typeof OMAHA_TURN_POT_PAIRED_RIVER_DATA;
export type OmahaTurnLinePeopleTable = typeof OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA;

/** The facing-bet people table (bluff, fold, nonTop20, flop, caller, riverRegions). */
export const omahaFacingBetPeopleTable = (): OmahaFacingBetPeopleTable =>
  mark()
    ? (OMAHA_FACING_BET_PEOPLE_PRIOR_PER_PLAYER as unknown as OmahaFacingBetPeopleTable)
    : OMAHA_FACING_BET_PEOPLE_PRIOR_DATA;
/** The hidden-corrected split cells (omahaPeoplePriorCountsHiddenBets). */
export const omahaPeoplePriorHiddenTable = (): OmahaPeoplePriorHiddenTable =>
  mark() ? OMAHA_PEOPLE_PRIOR_HIDDEN_PER_PLAYER : OMAHA_PEOPLE_PRIOR_HIDDEN_DATA;
/** The heads-up river bet cells by pot type (omahaRiverBetPriorIsPotTypeSplit). */
export const omahaRiverPotTable = (): OmahaRiverPotTable =>
  mark() ? OMAHA_RIVER_POT_PRIOR_PER_PLAYER : OMAHA_RIVER_POT_PRIOR_DATA;
/** The turn bet cells by pot type and flop line (omahaTurnBetPriorIsPotTypeSplit). */
export const omahaTurnPotTable = (): OmahaTurnPotTable =>
  mark() ? OMAHA_TURN_POT_PRIOR_PER_PLAYER : OMAHA_TURN_POT_PRIOR_DATA;
/** The river check-down after a called paired-turn bet (omahaTurnBetPriorIsPotTypeSplit). */
export const omahaTurnPotPairedRiverTable = (): OmahaTurnPotPairedRiverTable =>
  mark() ? OMAHA_TURN_POT_PAIRED_RIVER_PER_PLAYER : OMAHA_TURN_POT_PAIRED_RIVER_DATA;
/** The turn cells by flop line (omahaTurnFacingBetPriorIsLineSplit). */
export const omahaTurnLinePeopleTable = (): OmahaTurnLinePeopleTable =>
  mark()
    ? (OMAHA_TURN_LINE_PEOPLE_PRIOR_PER_PLAYER as unknown as OmahaTurnLinePeopleTable)
    : OMAHA_TURN_LINE_PEOPLE_PRIOR_DATA;
const FOLD_LIVE = (peopleFoldTables as unknown as { cells: Record<string, OmahaPeopleAnswerCell> })
  .cells;
/** People's heads-up fold to an opening turn / river bet (HorseOmahaPeopleFold, V38's river cells): prices a Horse bet. */
export const omahaPeopleFoldCells = (): Readonly<Record<string, OmahaPeopleAnswerCell>> =>
  markFold() ? OMAHA_PEOPLE_FOLD_PER_PLAYER.cells : FOLD_LIVE;
const MW_LIVE = (
  multiwayRiverFoldTables as unknown as { cells: Record<string, OmahaPeopleAnswerCell> }
).cells;
/** People's multiway fold to an opening river bet (HorseOmahaMultiwayRiverBluff): prices a Horse bet. */
export const omahaMultiwayRiverFoldCells = (): Readonly<Record<string, OmahaPeopleAnswerCell>> =>
  markFold() ? OMAHA_MULTIWAY_RIVER_FOLD_PER_PLAYER.cells : MW_LIVE;
/** People's fold to a postflop raise (HorseOmahaPeopleRaiseFold): prices a Horse raise. */
export const omahaPeopleRaiseFoldCells = (): Readonly<Record<string, readonly [number, number]>> =>
  markFold() ? OMAHA_PEOPLE_RAISE_FOLD_PER_PLAYER_CELLS : OMAHA_PEOPLE_RAISE_FOLD_CELLS;

/** The live table versions (unchanged readers report them). */
export const OMAHA_PEOPLE_FOLD_LIVE_VERSION: string = (peopleFoldTables as { version: string })
  .version;
export const OMAHA_MULTIWAY_RIVER_FOLD_LIVE_VERSION: string = (
  multiwayRiverFoldTables as { version: string }
).version;
