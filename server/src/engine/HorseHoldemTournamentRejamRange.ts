/**
 * THE MEASURED RE-JAM RANGE (holdemTournamentRejamCallReadsMeasuredRange, default OFF; PLO lead-17 nlh-rejam,
 * 2026-12-10).
 *
 * The defect it answers: with a Hold'em tournament raise-defence option on, the all-in call price
 * (HorseLogic.priceHoldemTournamentPreflopAllInCall) read a jam over an open, or over a 3-bet, from the solved
 * equilibrium jam range (HorseHoldemTournamentRaiseDefenceSolved.solvedJamRange): the range a solver re-jams, not the
 * range the players at the table re-jam. On real cards (lane nlh-decisions, 2026-12-09) the calls it added against
 * re-jams lost 0.61 +/- 0.27 bb each (n 223).
 *
 * The fix: the re-jammer's range is what re-jammers have SHOWN (HorseHoldemTournamentRejamRange.data.ts: every shown
 * re-jam of the fit window, each player counted once, by the re-jammer's depth, his seat and the size of the first
 * raise, a thin cell pooled toward its parent), moved by the re-jammer's own record where that record clears its
 * uncertainty (HorseOpponentExploit: his re-raise share more than two standard errors from the population's). Never the solved
 * range, never the first-in jam range. Where nothing is measured (a jam over a jam, a later raise) the caller keeps
 * the widths the price has without any raise-defence option.
 *
 * One rule for every re-jammer: nothing here reads who he is (a person or a Horse); a wide or a tight re-jammer is
 * told apart only by his own record.
 *
 * Pure: no clock, no random draw, no identity, no unshown card.
 */
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { exploitEnvelopeFor, type OpponentExploitRead } from './HorseOpponentExploit.js';
import {
  HOLDEM_TOURNAMENT_REJAM_BIN_EDGES,
  HOLDEM_TOURNAMENT_REJAM_CELLS,
  HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES,
  HOLDEM_TOURNAMENT_REJAM_OPEN_SMALL_MAX_BB,
} from './HorseHoldemTournamentRejamRange.data.js';

export type RejamSeat = 'bb' | 'sb' | 'other';

/** The bounds of a re-jammer's own-record scale (his re-raise share over the population's). */
export const REJAM_OWN_SCALE_MIN = 0.5;
export const REJAM_OWN_SCALE_MAX = 3;

/** Each class's place in STRENGTH_ORDER: the share of all hands stronger than its middle combo (0..1). */
const CLASS_PLACE: Float64Array = (() => {
  const out = new Float64Array(169);
  let cum = 0;
  for (const i of STRENGTH_ORDER) {
    const n = holdemClassComboCount(HOLDEM_CLASSES[i]);
    out[i] = (cum + n / 2) / 1326;
    cum += n;
  }
  return out;
})();

/** The shown share per unit of strength place at place x (piecewise constant over the bins; 0 past the last edge). */
function densityAt(shares: readonly number[], x: number): number {
  const edges = HOLDEM_TOURNAMENT_REJAM_BIN_EDGES;
  let lo = 0;
  for (let b = 0; b < edges.length; b++) {
    const hi = edges[b];
    if (x < hi) return shares[b] / (hi - lo);
    lo = hi;
  }
  return 0;
}

const depthBucket = (depthBB: number): number => {
  const edges = HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES;
  for (let i = 0; i < edges.length; i++) if (depthBB < edges[i]) return i;
  return edges.length;
};

/** The measured cell of a re-jam: the most specific key the data holds (depth, seat, first-raise size). */
export function rejamCellKey(args: {
  raiseIndex: number;
  depthBB: number;
  seat: RejamSeat;
  openBB: number;
}): string | null {
  if (args.raiseIndex !== 2 && args.raiseIndex !== 3) return null;
  if (!Number.isFinite(args.depthBB) || !(args.depthBB > 0)) return null;
  const d = depthBucket(args.depthBB);
  const size =
    Number.isFinite(args.openBB) && args.openBB > 0
      ? args.openBB <= HOLDEM_TOURNAMENT_REJAM_OPEN_SMALL_MAX_BB
        ? 'small'
        : 'big'
      : null;
  const keys = [
    size !== null ? `${args.raiseIndex}|${d}|${args.seat}|${size}` : null,
    `${args.raiseIndex}|${d}|${args.seat}`,
    `${args.raiseIndex}|${d}`,
    `${args.raiseIndex}`,
  ];
  for (const k of keys) if (k !== null && HOLDEM_TOURNAMENT_REJAM_CELLS[k]) return k;
  return null;
}

/** His own record is read only past this many standard errors of the population's share at his sample. */
export const REJAM_OWN_RECORD_Z = 2;
/** ...and only on at least this many (decayed) opportunities to re-raise. */
export const REJAM_OWN_RECORD_MIN_OPPS = 10;

/**
 * His own record's scale: his re-raise share (HorseOpponentExploit posterior, already shrunk toward the population)
 * over the population's, read only where the record clears its uncertainty: at least REJAM_OWN_RECORD_MIN_OPPS
 * opportunities and a share more than REJAM_OWN_RECORD_Z standard errors (the population share's binomial error at
 * his sample) from the population's, either way. Null otherwise: the measured prior is read as it is.
 */
export function rejamOwnScale(
  read: OpponentExploitRead | null | undefined,
  variant: string | undefined
): number | null {
  if (!read || read.presumed === true) return null;
  const s = read.stats.threeBet;
  if (!s || !Number.isFinite(s.mean) || !(s.n >= REJAM_OWN_RECORD_MIN_OPPS)) return null;
  const env = exploitEnvelopeFor(read.scope, variant)?.threeBet;
  if (!env || !(env.mean > 0) || !(env.mean < 1)) return null;
  const se = Math.sqrt((env.mean * (1 - env.mean)) / s.n);
  if (!(Math.abs(s.mean - env.mean) > REJAM_OWN_RECORD_Z * se)) return null;
  const scale = s.mean / env.mean;
  if (!Number.isFinite(scale) || !(scale > 0)) return null;
  return Math.max(REJAM_OWN_SCALE_MIN, Math.min(REJAM_OWN_SCALE_MAX, scale));
}

export interface MeasuredRejamRange {
  readonly range: HoldemClassRange;
  /** The data cell read. */
  readonly cell: string;
  /** Players behind that cell's own measurement (0 where the cell is its parent's). */
  readonly players: number;
  /** The own-record scale applied (1 without one). */
  readonly scale: number;
}

/**
 * The range a re-jammer holds: the shown composition of his cell, stretched along the strength order by his own
 * record's scale (a player who re-raises twice as often as the population holds, at each place x, what the
 * population holds at x / 2). Null where no cell is measured.
 */
export function measuredRejamRange(args: {
  raiseIndex: number;
  depthBB: number;
  seat: RejamSeat;
  openBB: number;
  ownScale: number | null;
}): MeasuredRejamRange | null {
  const key = rejamCellKey(args);
  if (key === null) return null;
  const cell = HOLDEM_TOURNAMENT_REJAM_CELLS[key];
  const scale =
    args.ownScale !== null && Number.isFinite(args.ownScale) && args.ownScale > 0
      ? Math.max(REJAM_OWN_SCALE_MIN, Math.min(REJAM_OWN_SCALE_MAX, args.ownScale))
      : 1;
  const range = new Float64Array(169);
  let max = 0;
  for (let i = 0; i < 169; i++) {
    const w = densityAt(cell.shares, CLASS_PLACE[i] / scale);
    range[i] = w;
    if (w > max) max = w;
  }
  if (!(max > 0)) return null;
  for (let i = 0; i < 169; i++) range[i] /= max;
  return { range, cell: key, players: cell.own ? cell.players : 0, scale };
}

/**
 * THE ONE PLACE THE RE-JAM CALL PICKS ITS RANGE. With the option on the solved range is never asked for (its thunk is
 * not called): the measured range, else the widths the price has without a raise-defence option. With the option off,
 * exactly what the price read before: the solved range where a raise-defence option supplies one, else the widths.
 */
export function rejamCallRange(args: {
  measuredOn: boolean;
  measured: () => HoldemClassRange | null;
  solved: () => HoldemClassRange | null;
  widths: () => HoldemClassRange;
}): HoldemClassRange {
  if (args.measuredOn) return args.measured() ?? args.widths();
  return args.solved() ?? args.widths();
}
