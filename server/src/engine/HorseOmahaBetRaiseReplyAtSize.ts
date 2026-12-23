/**
 * THE RAISER'S RAISE RATE AT THE BET'S OWN SIZE (omahaBetRaiseReplyReadsRateAtBetSize; PLO/NLH Strategy lane lead-25 worker
 * smallbet27, 2026-12-23; default OFF, read `=== true`). Successor of omahaSmallBetRaiseReplyReadsRaiseRate, whose node
 * finder, stand-down, formula for the non-value share and street verdict it keeps (HorseOmahaSmallBetRaiseReply.ts).
 *
 * WHY (docs/horse-root-causes.d/a-raise-rate-was-read-behind-a-size-step-and-a-heavy-weight.md). Two inputs were wrong:
 * 1. THE WEIGHT. The record was shrunk to the population rate with the statistic's stored weight, 254 to 400 faced bets. That
 *    weight is fitted over every stored profile, and nearly all of them are Horses, who differ little. People differ far
 *    more: fitted on people the weight is 30 on the flop (95% 16-70, 114 people) and 30 on the turn (14-80, 108 people; the two
 *    halves read 35 and 150, so the cautious end, 80, is used). Fitted on people, applied to every raiser with no label.
 * 2. THE SIZE STEP. A bet of 39% of the pot was priced and a bet of exactly 40% was not (hand 102e3069: 4 into 10). The raise
 *    rate does not step there (the frequent raiser: flop .18 at .38-.40, .16 at .40-.42, .19 at .42-.46; turn .25 / .23 / .25).
 *
 * WHAT. rate(x) = (1 - w) x small-cell rate + w x middle-cell rate, w = 0 at or below the small cell's mean bet, 1 at or above
 * the middle cell's mean bet, a straight line between. Each cell is shrunk to its own population rate, the population rate is
 * blended with the same w, and the errors add in squares. Nothing changes suddenly anywhere below the end of the node.
 *
 * WHAT THE RECORD ADDS CARRIES THE CALL (HorseOmahaSmallBetRaiseReply.ts). The price at his rate must beat its margin after what
 * the same price already found at the population rate is taken off. Without that, a raiser whose record is above the population
 * by luck turned folds the price had always liked and the rules had not (31 of 972 folds to Horse raisers on four recorded days).
 *
 * WHERE IT STOPS: 75% of the pot, the end of the middle cell. From there on only 4 (flop) and 26 (turn) shown raising hands of
 * anyone with a rate above the population's exist, and his rate there is not above it: the share would have no evidence.
 */

/** the decision HUD's two size cells the rate is read from: s = under 40% of the pot, m = 40% to 75% */
export type OmahaBetRaiseReplyBand = 's' | 'm';
/** faced bets the population rate is worth, fitted on how people differ (src/kfit.py of lane smallbet27) */
export const OMAHA_BET_RAISE_REPLY_K = Object.freeze({ flop: 30, turn: 80 });
/** mean first wager of each cell over the pot, heads-up, hands with a person, Nov 19 - Dec 22 2026 */
export const OMAHA_BET_RAISE_REPLY_CELL_MEAN = Object.freeze({
  flop: { s: 0.285, m: 0.503 }, // n 1,667 and 1,583
  turn: { s: 0.283, m: 0.537 }, // n 861 and 929
});
/** the end of the middle cell: no evidence for the share beyond it */
export const OMAHA_BET_RAISE_REPLY_MAX_FRAC = 0.75;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One cell as the decision HUD holds it: faced bets, raises and the population rate (a cell he never faced has n 0). */
export interface OmahaBetRaiseReplyCell {
  n: number;
  hits: number;
  prior: number | null;
}

/** The weight of the middle cell for a bet of this size. */
export function omahaBetRaiseReplyMiddleWeight(street: 'flop' | 'turn', frac: number): number {
  const { s, m } = OMAHA_BET_RAISE_REPLY_CELL_MEAN[street];
  return Math.max(0, Math.min(1, (frac - s) / (m - s)));
}

/** rate and squared error of one cell under the fitted weight */
function cellRate(
  c: OmahaBetRaiseReplyCell,
  k: number
): { rate: number; error2: number; prior: number } | null {
  if (!fin(c.prior) || !(c.prior > 0) || !(c.prior < 1)) return null;
  if (!fin(c.n) || !fin(c.hits) || c.n < 0) return null;
  const rate = (Math.max(0, Math.min(c.n, c.hits)) + k * c.prior) / (c.n + k);
  return { rate, error2: (rate * (1 - rate)) / (c.n + k), prior: c.prior };
}

/**
 * What the record says about a raise of a bet of this size; null = stand down: a cell the size needs has no population rate,
 * he has never faced a bet in the cells the size reads, or his rate one standard error low is not above the population's.
 */
export function omahaBetRaiseReplyShareAtSize(
  cells: Readonly<Record<OmahaBetRaiseReplyBand, OmahaBetRaiseReplyCell | null>>,
  street: 'flop' | 'turn',
  frac: number,
  qBase: number
): { q: number; rho: number; narrow: number; population: number; n: number } | null {
  if (!fin(frac) || !(frac > 0) || !(frac < OMAHA_BET_RAISE_REPLY_MAX_FRAC) || !fin(qBase))
    return null;
  const w = omahaBetRaiseReplyMiddleWeight(street, frac);
  const k = OMAHA_BET_RAISE_REPLY_K[street];
  let rho = 0;
  let error2 = 0;
  let population = 0;
  let n = 0;
  for (const [band, share] of [
    ['s', 1 - w],
    ['m', w],
  ] as const) {
    if (!(share > 0)) continue;
    const cell = cells[band];
    const r = cell ? cellRate(cell, k) : null;
    if (!cell || !r) return null;
    rho += share * r.rate;
    error2 += share * share * r.error2;
    population += share * r.prior;
    n += cell.n;
  }
  if (!(n > 0)) return null;
  const narrow = rho - Math.sqrt(error2);
  if (!(narrow > population)) return null;
  const base = Math.max(0, Math.min(1, qBase));
  const q = 1 - ((1 - base) * population) / narrow;
  return { q: Math.max(base, Math.min(0.98, q)), rho, narrow, population, n };
}
