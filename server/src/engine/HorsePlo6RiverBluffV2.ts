/**
 * plo6RiverBluffIsPricedOnPeopleFoldsV2 (default OFF) — PLO lead-16 worker plo6-river-v2, 2026-12-08.
 * Owner order 2026-12-08 2:44 PM CST: PLO6 Horse play is audited and improved fully (this supersedes the 2026-11-19
 * "PLO6 never" notes for PLO6 work done under that order).
 *
 * SUCCESSOR to plo6RiverBluffIsPricedOnPeopleFolds (HorsePlo6RiverBluff.ts, v1). v1's one grade failed two bars, and
 * a third defect sat under its fold data; this option fixes exactly those three and nothing else
 * (root cause: docs/horse-root-causes.d/plo6-river-bluff-v1-priced-an-amount-it-did-not-bet.md):
 *  1. PRICED = BET. v1 priced the card-impact candidate amounts, then the engine's legalizer rounded a stack-capped
 *     candidate down to the chip unit, so 89 added bets were amounts no row had priced (B6). Here every candidate is
 *     LEGALIZED FIRST and only legal amounts are priced; the amount bet is re-legalized and must equal the priced row,
 *     or nothing changes.
 *  2. HIS RECORD WITH ITS UNCERTAINTY. v1 moved people's fold by his river record shrunk with k = 75.9 answers, so a
 *     calling station was bluffed until about fifty of his answers had built up (B4b, -0.905 +/- 0.425). Here his fold
 *     multiplier is the people cell times his RELATIVE record r, where r has the measured between-player spread as its
 *     prior (mean 1, relative sd `spread`; each player counted once) and his answers as the likelihood (folds / (opps x
 *     population fold), variance (1 - p) / (opps x p)); the two combine by precision. The bluff is priced at the LOWER
 *     0.75 bound of that multiplier (posterior mean - 0.674 sd, the cell's own standard error included): it is bet
 *     only when P(the bluff beats the check) >= 0.75, so a player whose record is too thin to support it is not
 *     bluffed, and a record of calls stops it after a few answers.
 *  3. EACH PLAYER COUNTED ONCE. v1 fit people's folds with each ANSWER counted once. Here a cell is the mean over its
 *     players of each player's folds / equilibrium folds (scripts/ops/plo6-river-bluff-v2-fit.mjs), refused when one
 *     player holds over 1/3 of its answers, the top three over 2/3, or it has under 5 players. FALLBACK PRIOR, in
 *     order: the PLO6 cell, the PLO4+PLO5 pooled cell, the PLO4 cell, the PLO5 cell (each: line+size, size, line,
 *     all); none -> equilibrium (m = 1). On the 30 days to 2026-12-08 every PLO6, PLO4+PLO5 and PLO5 cell is refused
 *     and the PLO4 cells are read.
 * Everything else is v1's: the spot (PLO6 high cash heads-up river, nothing to call, a final CHECK), his range (v1's
 * PLO6 people range cell unless refused, then the PLO5 cell), exact six-card card removal, omahaRiverOpeningPrice and
 * the best bluff row (the Horse winning under half when called). Only a check into a bet; never a raise, never facing
 * a bet, never multiway. No identity input, no unshown card, no random draw, no size rule.
 * Receipt `plo6_river_bluff_priced_v2`.
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { omahaCardImpactAmounts } from './HorseOmahaCardImpact.js';
import {
  omahaOpeningBinsOnBoard,
  omahaRiverOpeningMathBluff,
  omahaRiverOpeningPrice,
  type OmahaRiverOpeningVerdict,
} from './HorseOmahaRiverOpeningBet.js';
import {
  omahaPeopleFoldLineOf,
  omahaPeopleFoldSizeCell,
  type OmahaPeopleFoldLine,
} from './HorseOmahaPeopleFold.js';
import { withSixCardCount } from './HorseOmahaFacingBetEv.js';
import { plo6RiverBluffHist, plo6RiverBluffSpot } from './HorsePlo6RiverBluff.js';
import tables from './HorsePlo6RiverBluffV2Tables.json' with { type: 'json' };

interface V2Cell {
  n: number;
  players: number;
  top1: number;
  top3: number;
  m: number;
  se: number;
  sd: number;
  refused: boolean;
}
const T = tables as unknown as {
  version: string;
  refuse: { top1: number; top3: number; minPlayers: number };
  order: { sources: string[] };
  spread: Record<string, number>;
  fallbackSpread: number;
  cells: Record<string, V2Cell>;
};
export const PLO6_RIVER_BLUFF_V2_TABLE_VERSION: string = T.version;
/** The one-sided 0.75 quantile of the normal: the bluff must beat the check with probability >= 0.75. */
export const PLO6_RIVER_BLUFF_V2_Z = 0.674;
/** Price-row error weight: the fold uncertainty is carried in the lower bound itself, so the row margin is ~0. */
const PRICED_ANSWERS = 1e9;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round2 = (n: number) => Math.round(n * 100) / 100;
const SIZE_ORDER = ['d>110', 'c70-110', 'b40-70', 'a<40'];

/** True when the cell passes the dominance rule (and the minimum players). */
export function plo6RiverBluffV2CellUsable(c: V2Cell | undefined | null): c is V2Cell {
  return (
    !!c &&
    !c.refused &&
    c.top1 <= T.refuse.top1 + 1e-9 &&
    c.top3 <= T.refuse.top3 + 1e-9 &&
    c.players >= T.refuse.minPlayers &&
    fin(c.m) &&
    c.m >= 0
  );
}

export interface Plo6RiverBluffV2Fold {
  m: number;
  se: number;
  spread: number;
  key: string | null;
}

/** People's fold multiplier for a Horse river bet of `ratio` x pot on this line: the first usable cell. */
export function plo6RiverBluffV2PeopleFold(
  line: OmahaPeopleFoldLine,
  ratio: number
): Plo6RiverBluffV2Fold {
  const size0 = omahaPeopleFoldSizeCell(ratio);
  for (const src of T.order.sources) {
    // a size above every cell of the source reads the biggest one it has
    let size = size0;
    for (
      let i = SIZE_ORDER.indexOf(size);
      i < SIZE_ORDER.length && !T.cells[`${src}|all|${size}`];
      i++
    )
      size = SIZE_ORDER[i];
    for (const key of [
      `${src}|${line}|${size}`,
      `${src}|all|${size}`,
      `${src}|${line}|all`,
      `${src}|all|all`,
    ]) {
      const c = T.cells[key];
      if (plo6RiverBluffV2CellUsable(c))
        return { m: c.m, se: c.se, spread: T.spread[src] ?? T.fallbackSpread, key };
    }
  }
  return { m: 1, se: 0, spread: T.fallbackSpread, key: null };
}

/**
 * His relative fold multiplier r (1 = the population) from his record and the between-player spread: the posterior
 * mean and sd. No record: mean 1, sd = spread.
 */
export function plo6RiverBluffV2Relative(
  record: { folds: number; opps: number; prior: number } | null,
  spread: number
): { r: number; sd: number; n: number } {
  const s = fin(spread) && spread > 0 ? spread : T.fallbackSpread;
  const prec0 = 1 / (s * s);
  if (
    !record ||
    !fin(record.folds) ||
    !fin(record.opps) ||
    !(record.opps > 0) ||
    !fin(record.prior) ||
    !(record.prior > 0) ||
    !(record.prior < 1)
  )
    return { r: 1, sd: s, n: 0 };
  const p = record.prior;
  const n = record.opps;
  const rHat = Math.min(record.folds, n) / (n * p);
  const precR = (n * p) / (1 - p);
  const prec = prec0 + precR;
  return { r: (prec0 * 1 + precR * rHat) / prec, sd: 1 / Math.sqrt(prec), n };
}

/** The lower 0.75 bound of his fold multiplier for this bet. */
export function plo6RiverBluffV2LowerMultiplier(
  fold: Plo6RiverBluffV2Fold,
  rel: { r: number; sd: number }
): number {
  const mean = fold.m * rel.r;
  const sd = Math.sqrt((fold.m * rel.sd) ** 2 + (rel.r * fold.se) ** 2);
  return Math.max(0, mean - PLO6_RIVER_BLUFF_V2_Z * sd);
}

export interface Plo6RiverBluffV2Result {
  decision: HorseDecision;
  changed: boolean;
  verdict?: OmahaRiverOpeningVerdict;
  /** the legal amounts priced */
  amounts?: number[];
  /** the priced row's amount and the fold cell read for it, when a bluff is bet */
  pricedAmount?: number;
  cellKey?: string | null;
  mLow?: number;
}

/**
 * The option's one entry. Every decision that is not a final check in the spot is returned as given (the same
 * object). `recordOf` reads his public answers to river aggression (null: none); `legalize` is the engine's legalizer.
 */
export function plo6RiverBluffV2Rule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  enabled: boolean,
  rake: number,
  legalize: (d: HorseDecision) => HorseDecision,
  recordOf: (opponent: SeatPlayer) => { folds: number; opps: number; prior: number } | null
): Plo6RiverBluffV2Result {
  const same: Plo6RiverBluffV2Result = { decision, changed: false };
  if (enabled !== true || decision.action !== 'check') return same;
  try {
    const spot = plo6RiverBluffSpot(hero, gs);
    if (!spot) return same;
    const range = plo6RiverBluffHist(spot.position, spot.prev);
    if (!range) return same;
    // fix 1: legalize every candidate first; price only what can be bet
    const legalOf = (amount: number): number | null => {
      const d = legalize({ ...decision, action: 'bet', amount });
      if (d.action !== 'bet' && d.action !== 'all_in') return null;
      const a = d.amount;
      if (!fin(a) || !(a > 0) || a > hero.stack + 0.005) return null;
      return round2(a);
    };
    const amounts: number[] = [];
    for (const a of omahaCardImpactAmounts(hero, spot.opponent, gs)) {
      const l = legalOf(a);
      if (l !== null && !amounts.some((x) => Math.abs(x - l) < 0.005)) amounts.push(l);
    }
    if (!amounts.length) return same;
    amounts.sort((a, b) => a - b);
    const bins = withSixCardCount(() =>
      omahaOpeningBinsOnBoard(
        hero.cards as Card[],
        gs.communityCards as Card[],
        (hero.knownDeadCards ?? []) as Card[],
        undefined,
        true
      )
    );
    if (!bins) return same;
    let rec: { folds: number; opps: number; prior: number } | null = null;
    try {
      rec = recordOf(spot.opponent);
    } catch {
      rec = null;
    }
    const line = omahaPeopleFoldLineOf(gs.actionHistory, 'river', hero.seat);
    const lowAt = new Map<number, { m: number; key: string | null }>();
    const foldAt = (B: number) => {
      const cell = plo6RiverBluffV2PeopleFold(line, B / gs.pot);
      // fix 2: his record with its uncertainty, against the measured spread of players
      const rel = plo6RiverBluffV2Relative(rec, cell.spread);
      const m = plo6RiverBluffV2LowerMultiplier(cell, rel);
      lowAt.set(round2(B), { m, key: cell.key });
      return { m, n: PRICED_ANSWERS };
    };
    const verdict = omahaRiverOpeningPrice(
      range.hist,
      bins,
      gs.pot,
      amounts,
      rake,
      foldAt(amounts[amounts.length - 1]),
      spot.position,
      foldAt
    );
    if (!verdict || verdict.kind !== 'bluff') return verdict ? { ...same, verdict, amounts } : same;
    const row = omahaRiverOpeningMathBluff(verdict);
    if (!row) return { ...same, verdict, amounts };
    const legal = legalize({ ...decision, action: 'bet', amount: row.amount });
    if (legal.action !== 'bet' && legal.action !== 'all_in') return { ...same, verdict, amounts };
    if (!fin(legal.amount) || Math.abs((legal.amount as number) - row.amount) > 0.005)
      return { ...same, verdict, amounts };
    const at = lowAt.get(round2(row.amount));
    return {
      decision: { ...decision, action: legal.action, amount: round2(legal.amount as number) },
      changed: true,
      verdict,
      amounts,
      pricedAmount: row.amount,
      cellKey: at?.key ?? null,
      mLow: at?.m,
    };
  } catch {
    return same;
  }
}
