/**
 * horsePostflopFlipsAreDecidedByConvergedEv (PLO / Horse strategy lane lead-20, worker nocoin2b, 2026-12-13; default
 * OFF, read `=== true`). Stage 2b of the owner's no-coin-flips ruling (no Horse decision is decided by a coin flip).
 *
 * WHY. Stage 2 (horsePostflopIsPricedNeverRolled, #13360) graded Evidence NOT MET. Its diagnosis (lane record
 * nocoin20d) found three parts that replace a decision with one the engine itself prices lower, on spots that were
 * never a draw: the tie rule (any EV gap under 2 SE went to the passive action, trailing the best EV by up to 3 bb
 * against the engine's own 0.12 bb indifference limit, HORSE_INDIFFERENCE_EV_BAND_BB), and the three value-price
 * sources. This option keeps only the parts the diagnosis found clean, and it implies neither that option nor any of
 * the three determinism options.
 *
 * WHAT (each part only with the option on; off, nothing here is evaluated). Postflop only.
 *  1. Bluff sites: priced exactly as horseBluffIsPricedNeverRolled prices them (HorseBluffIsPricedNeverRolled.ts): the
 *     bet exactly when its EV beats the check's on each live opponent's measured fold. Where the site's size was a
 *     draw inside the engine's own size band, the size is the band's low end, midpoint or high end, whichever that same
 *     price values highest (the midpoint on a tie): never a draw, never a size the engine does not already use.
 *  2. The main single-board postflop equity estimate is CONVERGED: 3x its sample budget, no early exit, drawn from a
 *     stream keyed by the node (saved and put back around it).
 *  3. The V38 indifference draw (HorseEvEngine.evaluateSpot, riverCallVerdict) is replaced by the HIGHEST converged EV:
 *     the best candidate, always. There is no tie rule and no passive default, so the pick trails the best converged
 *     EV by exactly 0 (the engine's limit is 0.12 bb).
 * It does NOT touch the value sites (lead, slowplay, dangered check, thin value, value raise): they keep today's
 * behaviour, draws included. Pricing them is stage 2c, still owed; preflop is stage 3, still owed.
 * No identity input, no unshown card, no clock, no fastRandom draw in this file.
 *
 * Record: docs/horse-option-authority.d/horsePostflopFlipsAreDecidedByConvergedEv.md.
 */

/** The converged estimate's sample budget, as a multiple of the variant's own. */
export const CONVERGED_EV_EQUITY_MULTIPLE = 3;
/** The positions inside a rolled size band the option compares (low end, midpoint, high end). */
export const CONVERGED_EV_SIZE_POSITIONS: readonly number[] = [0.5, 0, 1];

/**
 * The position in a rolled size band whose priced EV is highest; the midpoint when no end beats it by more than
 * `eps`. `evAt(u)` is the priced EV of the bet at band position u, or null when it cannot be priced. Pure.
 */
export function convergedEvSizePosition(evAt: (u: number) => number | null, eps: number): number {
  let bestU = 0.5;
  const mid = evAt(0.5);
  let bestEv = typeof mid === 'number' && Number.isFinite(mid) ? mid : -Infinity;
  for (const u of CONVERGED_EV_SIZE_POSITIONS) {
    if (u === 0.5) continue;
    const ev = evAt(u);
    if (typeof ev === 'number' && Number.isFinite(ev) && ev > bestEv + Math.max(0, eps)) {
      bestEv = ev;
      bestU = u;
    }
  }
  return bestU;
}

// ── the decision's trace (read by tests and the grade harness; no decision reads it) ─────────────────────────────
export interface ConvergedEvTraceEntry {
  /** 'bluff' | 'bluff_size' | 'v38' | 'v38_facing' | 'v38_river_call' */
  site: string;
  /** the site's verdict is a wager (bet / raise / call on the river-call site) */
  bet: boolean;
  /** the converged equity the site read */
  eq: number;
  /** the site would have drawn with the option off (a mix pool of more than one action, a frequency roll) */
  flip: boolean;
  /** the priced EV of each action kind at the site, in big blinds (the highest of a kind) */
  evBb: Record<string, number>;
  /** the EV the site's pick trails the best priced EV by, in big blinds (0 by construction) */
  trailBb: number;
  /** the pick's action kind */
  pick: string;
  frac?: number;
  fold?: number;
}
const TRACE_MAX = 24;
let trace: ConvergedEvTraceEntry[] = [];
export function convergedEvTraceReset(): void {
  trace = [];
}
export function convergedEvTraceNote(e: ConvergedEvTraceEntry): void {
  if (trace.length < TRACE_MAX) trace.push(e);
}
export function convergedEvTrace(): readonly ConvergedEvTraceEntry[] {
  return trace.slice();
}
