/**
 * THE OPENER CALLS A RE-JAM ON ITS MEASURED RATE (holdemTournamentOpenerCallsAReJamOnItsMeasuredRate, default OFF; PLO lane
 * worker spinsfix26, 2026-12-22; root cause: docs/horse-root-causes.d/the-re-jam-width-was-one-line-for-every-table.md).
 *
 * The defect. The all-in call price (holdemTournamentAllInCallIsPriced, on) gives anyone who moves all in over one raise
 * the top REJAM_WIDTH of hands: 18% at 8 big blinds to 6% at 25, whatever the format and however many are dealt. People in
 * Spins do it 36 to 43% of the time at 6 to 15 big blinds heads-up and 32% at 15 to 20; in heads-up Sit & Gos 20% and 6%.
 * On the same decisions, call against fold, 20 of 85 folds of a Horse that had opened heads-up in a Spin lose to the call
 * even against the range of the measured width that is worst for the Horse's own hand (28.5 +/- 12.1 bb, both halves of
 * Nov 1 - Dec 22 2026).
 *
 * The fix is the width, at the one place the price picks it. Where the Horse made the first raise, one opponent moved all
 * in over it and nobody else is in the hand:
 *   E = the engine's width at his depth;  r +/- s = the measured all-in re-raise rate of the cell (format | players dealt |
 *   depth band; people's public actions, error clustered by person: HorseHoldemTournamentOpenerRejamRate.data.ts);
 *   W = r - s where r - s > E;  W = r + s where r + s < E;  else W = E   (a rate inside its own error moves nothing);
 *   W is scaled by the re-jammer's OWN re-raise record where that record clears its uncertainty (rejamOwnScale).
 * The rate of a cell weighs each person by his opportunities, cut so that nobody holds more than a third of the cell (the
 * repository's one-player rule, built into the fit). A cell needs a weight of OPENER_REJAM_MIN_OPPORTUNITIES after that cut
 * from OPENER_REJAM_MIN_PLAYERS people, none over OPENER_REJAM_MAX_TOP_WEIGHT of the raw count. The range is the top W of hands in the engine's own strength order: for a given width, close to the strongest
 * range he can hold, so the price is a floor for the call. Everything else of the price is unchanged.
 *
 * One rule for every re-jammer: nothing here reads who he is. Pure: no clock, no random draw, no identity, no card.
 */
import {
  OPENER_REJAM_RATE_DATA,
  OPENER_REJAM_RATE_DEPTH_EDGES,
  type OpenerRejamRateCell,
} from './HorseHoldemTournamentOpenerRejamRate.data.js';

export const OPENER_REJAM_RATE_OPTION =
  'holdemTournamentOpenerCallsAReJamOnItsMeasuredRate' as const;

/** A cell is read only with this much weight (opportunities after the one-player cut), from this many people, none
 *  holding more than this share of the raw count. */
export const OPENER_REJAM_MIN_OPPORTUNITIES = 30;
export const OPENER_REJAM_MIN_PLAYERS = 5;
export const OPENER_REJAM_MAX_TOP_WEIGHT = 0.5;
/** The measured rate is read one standard error toward the engine's width. */
export const OPENER_REJAM_ERRORS = 1;
/** The bounds of a width after the re-jammer's own record. */
export const OPENER_REJAM_WIDTH_MIN = 0.01;
export const OPENER_REJAM_WIDTH_MAX = 1;

export function openerRejamDepthBand(effectiveBB: number): number {
  const edges = OPENER_REJAM_RATE_DEPTH_EDGES;
  for (let i = 0; i < edges.length; i++) if (effectiveBB < edges[i]) return i;
  return edges.length;
}

export function openerRejamCellKey(format: string, dealt: number, effectiveBB: number): string {
  return `${format}|${dealt}|${openerRejamDepthBand(effectiveBB)}`;
}

/** The cell of a spot where it is a population estimate; null where nothing is measured or the cell is thin. */
export function openerRejamCell(
  format: string | null | undefined,
  dealt: number,
  effectiveBB: number,
  cells: Readonly<Record<string, OpenerRejamRateCell>> = OPENER_REJAM_RATE_DATA.cells
): { key: string; cell: OpenerRejamRateCell } | null {
  if (typeof format !== 'string' || format.length === 0) return null;
  if (!Number.isInteger(dealt) || dealt < 2) return null;
  if (!Number.isFinite(effectiveBB) || !(effectiveBB > 0)) return null;
  const key = openerRejamCellKey(format, dealt, effectiveBB);
  const cell = cells[key];
  if (!cell) return null;
  if (
    !(cell.weight >= OPENER_REJAM_MIN_OPPORTUNITIES) ||
    !(cell.players >= OPENER_REJAM_MIN_PLAYERS) ||
    !(cell.topWeight <= OPENER_REJAM_MAX_TOP_WEIGHT) ||
    cell.se === null ||
    !Number.isFinite(cell.se) ||
    !Number.isFinite(cell.rate)
  )
    return null;
  return { key, cell };
}

export interface OpenerRejamWidth {
  /** The width the price reads. */
  readonly width: number;
  /** The engine's width it replaces. */
  readonly engineWidth: number;
  /** The measured cell. */
  readonly cell: string;
  /** Which way the measured rate moved the width before the own record ('none': the rate is inside its error). */
  readonly moved: 'wider' | 'tighter' | 'none';
  /** The own-record scale applied (1 without one). */
  readonly scale: number;
}

/**
 * The width of a re-jam over the Horse's own open; null where the price keeps its own (no measured cell, or the rate is
 * inside its error of the engine's width and no own record is read).
 */
export function openerRejamWidth(args: {
  format: string | null | undefined;
  dealt: number;
  effectiveBB: number;
  engineWidth: number;
  ownScale: number | null;
  cells?: Readonly<Record<string, OpenerRejamRateCell>>;
}): OpenerRejamWidth | null {
  const e = args.engineWidth;
  if (!Number.isFinite(e) || !(e > 0)) return null;
  const found = openerRejamCell(args.format, args.dealt, args.effectiveBB, args.cells);
  if (found === null) return null;
  const { rate, se } = found.cell;
  const s = (se as number) * OPENER_REJAM_ERRORS;
  let w = e;
  let moved: OpenerRejamWidth['moved'] = 'none';
  if (rate - s > e) {
    w = rate - s;
    moved = 'wider';
  } else if (rate + s < e) {
    w = rate + s;
    moved = 'tighter';
  }
  const scale =
    args.ownScale !== null && Number.isFinite(args.ownScale) && args.ownScale > 0
      ? args.ownScale
      : 1;
  if (moved === 'none' && scale === 1) return null;
  const width = Math.max(OPENER_REJAM_WIDTH_MIN, Math.min(OPENER_REJAM_WIDTH_MAX, w * scale));
  if (width === e) return null;
  return { width, engineWidth: e, cell: found.key, moved, scale };
}
