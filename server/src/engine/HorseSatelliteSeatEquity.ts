/**
 * SATELLITE SEAT EQUITY (satelliteSeatEquityDecidesBeforeChips, PLO lead-17 worker nlh-sat 2026-12-10; default OFF).
 *
 * A satellite pays identical seats. A stack that holds a seat gains nothing by winning chips it does not need and
 * loses the seat when it loses chips it needed, so its decisions are priced on the probability of finishing in a
 * seat, never in chips. This module is that probability, pure and deterministic:
 *
 *  - finishing order is Malmuth-Harville (Plackett-Luce) on each stack ABOVE THE BLIND RUNWAY: every stack pays the
 *    same blinds while the remaining busts happen (the engine's own runway, satelliteRead: (1.5 + ante orbit cost)
 *    x (2 x busts needed + 2) big blinds). A stack that cannot pay it is expected to blind out first and finishes
 *    behind every stack that can (its weight is a millionth of its chips, so those stacks still order among
 *    themselves by size). Plain Malmuth-Harville has no blinds, so it calls a locked seat's loss of chips that
 *    leaves it under its runway almost free: the reason the successor option still called 10 of 34 seat-at-risk
 *    all-ins.
 *  - the expected prize is read from the event's award ladder (equal seats plus the left-over place) in units of one
 *    seat, so a seat is 1.
 *  - common random numbers: one fixed table of exponential draws, column i always for slot i, so outcomes of one
 *    decision differ only by the chips that move.
 */

/** Draws of the finishing order per evaluation. */
export const SATELLITE_SEAT_EQUITY_DRAWS = 2000;
/** The widest field priced (the stack vector is the whole field). Wider fields are out of scope. */
export const SATELLITE_SEAT_EQUITY_FIELD_MAX = 60;
/** A stack below the runway keeps this share of its chips as its finishing weight. */
export const SATELLITE_SEAT_EQUITY_UNDER_RUNWAY_WEIGHT = 1e-6;
/** Seat-equity changes smaller than this (in seats) are noise of the estimate, not a change. */
export const SATELLITE_SEAT_EQUITY_NOISE = 0.003;

let draws: Float64Array | null = null;
function expDraws(): Float64Array {
  if (draws) return draws;
  const n = SATELLITE_SEAT_EQUITY_DRAWS * SATELLITE_SEAT_EQUITY_FIELD_MAX;
  const out = new Float64Array(n);
  // mulberry32, fixed seed: the same table in every process
  let a = 0x5a7e11 >>> 0;
  for (let i = 0; i < n; i++) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    out[i] = -Math.log(1 - u);
  }
  draws = out;
  return out;
}

/**
 * Hero's expected prize in seats: stacks (chips, the whole field, one slot per player still in; 0 = busted in this
 * outcome), hero's slot, the award ladder (payoutPct, first place first) and the blind runway in chips. Null where the
 * inputs cannot be priced.
 */
export function satelliteSeatEquity(
  stacks: readonly number[],
  hero: number,
  payoutPct: readonly number[],
  runwayChips: number
): number | null {
  const n = stacks.length;
  if (n < 2 || n > SATELLITE_SEAT_EQUITY_FIELD_MAX || hero < 0 || hero >= n) return null;
  if (!Array.isArray(payoutPct) || payoutPct.length < 1) return null;
  let seat = 0;
  for (const v of payoutPct) if (Number.isFinite(v) && v > seat) seat = v;
  if (!(seat > 0)) return null;
  const runway = Number.isFinite(runwayChips) && runwayChips > 0 ? runwayChips : 0;
  const pay = (place: number): number => {
    const v = payoutPct[place];
    return Number.isFinite(v) && (v as number) > 0 ? (v as number) / seat : 0;
  };
  let liveOthers = 0;
  for (let i = 0; i < n; i++) if (i !== hero && stacks[i] > 0) liveOthers++;
  // A bust in this outcome finishes below everyone still in.
  if (!(stacks[hero] > 0)) return pay(liveOthers);
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = stacks[i];
    if (!(s > 0) || !Number.isFinite(s)) continue;
    w[i] = s > runway ? s - runway : s * SATELLITE_SEAT_EQUITY_UNDER_RUNWAY_WEIGHT;
  }
  const E = expDraws();
  const M = SATELLITE_SEAT_EQUITY_FIELD_MAX;
  let total = 0;
  for (let d = 0; d < SATELLITE_SEAT_EQUITY_DRAWS; d++) {
    const row = d * M;
    const kh = E[row + hero] / w[hero];
    let rank = 0;
    for (let i = 0; i < n; i++) {
      if (i === hero || !(w[i] > 0)) continue;
      if (E[row + i] / w[i] < kh) rank++;
    }
    total += pay(rank);
  }
  return total / SATELLITE_SEAT_EQUITY_DRAWS;
}
