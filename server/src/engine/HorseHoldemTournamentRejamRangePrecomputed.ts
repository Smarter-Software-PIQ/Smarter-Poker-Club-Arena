/**
 * THE PRECOMPUTED RE-JAM RANGES (holdemTournamentRejamCallReadsPrecomputedRange, default OFF; PLO lead-17
 * nlh-rejam2, 2026-12-10). The successor of holdemTournamentRejamCallReadsMeasuredRange with the SAME decision: the
 * same measured re-jam range (HorseHoldemTournamentRejamRange), read at the same pick point, priced the same way.
 *
 * What differs is cost only. Every measured cell's range without an own-record stretch is built ONCE, when this module
 * loads, by measuredRejamRange itself (the very function the graded option calls per decision), so a decision copies
 * a stored table instead of rebuilding it. A stretched range (the re-jammer's own record read) is built per decision
 * by measuredRejamRange, exactly as before. Each read hands out a copy: no caller can change the stored table.
 *
 * Pure: no clock, no random draw, no identity, no unshown card.
 */
import {
  measuredRejamRange,
  rejamCellKey,
  REJAM_OWN_SCALE_MAX,
  REJAM_OWN_SCALE_MIN,
  type MeasuredRejamRange,
  type RejamSeat,
} from './HorseHoldemTournamentRejamRange.js';
import {
  HOLDEM_TOURNAMENT_REJAM_CELLS,
  HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES,
  HOLDEM_TOURNAMENT_REJAM_OPEN_SMALL_MAX_BB,
} from './HorseHoldemTournamentRejamRange.data.js';

interface RejamArgs {
  raiseIndex: number;
  depthBB: number;
  seat: RejamSeat;
  openBB: number;
  ownScale: number | null;
}

/**
 * Arguments that land on a cell key exactly (a depth inside the key's bucket, an open on the key's side of the small
 * line), so measuredRejamRange itself builds the stored range. A key the lookup would never return for these
 * arguments (a refused cell resolves to its parent) is skipped: it is never read.
 */
function argsForKey(key: string): RejamArgs | null {
  const parts = key.split('|');
  const raiseIndex = Number(parts[0]);
  if (parts.length < 2) return null;
  const d = Number(parts[1]);
  const edges = HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES;
  const lo = d === 0 ? 0 : edges[d - 1];
  const hi = d < edges.length ? edges[d] : lo + 10;
  const seat = (parts[2] ?? 'other') as RejamSeat;
  const open =
    parts[3] === 'big'
      ? HOLDEM_TOURNAMENT_REJAM_OPEN_SMALL_MAX_BB + 0.5
      : HOLDEM_TOURNAMENT_REJAM_OPEN_SMALL_MAX_BB - 0.25;
  return {
    raiseIndex,
    depthBB: (lo + hi) / 2,
    seat,
    openBB: parts.length >= 4 ? open : Number.NaN,
    ownScale: null,
  };
}

const STORED: ReadonlyMap<string, MeasuredRejamRange> = (() => {
  const out = new Map<string, MeasuredRejamRange>();
  for (const key of Object.keys(HOLDEM_TOURNAMENT_REJAM_CELLS)) {
    const args = argsForKey(key);
    if (!args) continue;
    const built = measuredRejamRange(args);
    if (built && built.cell === key) out.set(key, built);
  }
  return out;
})();

/** The number of cells stored at module load (tests). */
export const REJAM_PRECOMPUTED_CELLS = STORED.size;

/**
 * measuredRejamRange, read from the stored table where no own record stretches it: the same range, cell, players and
 * scale (law aHoldemTournamentRejamCallReadsThePrecomputedRange compares it with measuredRejamRange on every cell).
 */
export function measuredRejamRangePrecomputed(args: RejamArgs): MeasuredRejamRange | null {
  const scaled =
    args.ownScale !== null && Number.isFinite(args.ownScale) && args.ownScale > 0
      ? Math.max(REJAM_OWN_SCALE_MIN, Math.min(REJAM_OWN_SCALE_MAX, args.ownScale)) !== 1
      : false;
  if (scaled) return measuredRejamRange(args);
  const key = rejamCellKey(args);
  if (key === null) return null;
  const stored = STORED.get(key);
  if (!stored) return measuredRejamRange(args);
  return {
    range: Float64Array.from(stored.range),
    cell: stored.cell,
    players: stored.players,
    scale: 1,
  };
}
