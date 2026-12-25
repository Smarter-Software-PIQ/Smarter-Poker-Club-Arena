/**
 * THE PLO4 RIVER OPENING BET IS PRICED ON WHO CONTINUES AT THIS POT (PLO lead-26 worker riverbet31, 2026-12-25).
 * omahaRiverOpeningBetIsPricedOnWhoContinuesByPot, default OFF (read `=== true`), switchable live.
 * The successor of omahaRiverOpeningBetIsPricedOnWhoContinues (HorseOmahaRiverWhoContinues.ts), which is not edited.
 *
 * WHY A SUCCESSOR (docs/horse-root-causes.d/the-river-who-continues-price-had-no-pot-size-and-one-table-for-three-
 * games.md). The first option was graded once on Dec 25 and failed two bars. Both failures are one defect in its cells:
 *  1. THREE GAMES IN ONE TABLE. In PLO5 and PLO6 a river opening bet by a middling hand EARNS against the check: the
 *     opponents fold 60 to 80% of such bets (PLO4: 45 to 63%). The PLO5 and PLO6 cells held 25 to 136 answered bets and
 *     were shrunk to a parent that is 85% PLO4, and the verdict was the check whenever the gain did not clear its
 *     margin, so thin cells turned winning bets into checks (66 PLO6 bets stopped in the graded window, all in
 *     position, hands that win 89% of showdowns: +6.1 +/- 2.7 bb a bet lost by checking).
 *  2. NO POT SIZE. In PLO4 the fold to a bet over 3/4 pot falls as the pot grows (62.7% under 15 bb, 55.4% at 15 to 30,
 *     52.1% at 30 to 60, 45.2% at 60 bb and more) and the bet's loss grows with it (-0.35, -3.2, -8.9, -25.7 bb). One
 *     cell priced every pot, so the small-pot bets it stopped did not lose and the large-pot bets it kept did.
 *
 * WHAT THIS DOES. PLO4 CASH ONLY (high only, one board, no bomb pot, never a tournament). PLO5 and PLO6 are outside
 * it for good: their decisions are returned as given (PLO6 is priced by its own rules and is never PLO5's or PLO4's).
 * Heads-up river, nothing to call, the Horse's first river action: a BET that reaches the end of the river opening
 * rules is priced on measured outcomes AT THIS POT and becomes the CHECK when the price, its errors included, does
 * not say the bet beats the check. It never makes a bet, a raise, a call or a fold.
 *
 *   q, the bands of q, the size classes, the share against the hands that continue against HIS fold, the value test
 *   and the gain are the first option's (omahaRiverWhoContinuesQ / Band / Size / Share): one definition.
 *   POT CLASS: the pot at the decision in big blinds: p0 under 15, p1 15 to under 30, p2 30 to under 60, p3 60 and more.
 *   HALF: each band is split at its middle (bandMids of the table); 'b1a' is the stronger half of b1, 'b1b' the
 *   weaker. The first table pooled the two halves and the data refute that pooling (answered bets of the stronger half
 *   won 0.040 of the final pot more than the cell, of the weaker half 0.049 less): nothing here pools them.
 *   Cells (HorseOmahaRiverWhoContinuesByPotTables.json; PLO4 hands only; public actions and outcomes; the betting
 *   Horse's own cards only to band its own decision; no opponent's unshown card; every opponent, no label):
 *     bets:   band + size -> half + size -> half + size + pot class -> half + size + pot class + position
 *     checks: band + position -> half + position -> half + position + pot class         (each shrunk by k into the next)
 *   A band + size parent under minParent answered bets, or a check parent under minParent checks: no change.
 *   f = the cell's fold moved by his own lifetime public river record against the PLO4 population (recordK, hard).
 *   gain = f fw P + (1 - f)(w' (P + 2B) - B) - v P; the bet stands only when gain > margin (the root sum of squares
 *   of the gain's move over one standard error of w, of v and of f). Otherwise the check.
 *
 * No hand category, no fixed frequency, no random draw, nothing keyed on an account, a name or a person/Horse flag.
 * Pure: no telemetry, no state. Off, or outside the spot, it returns the decision it was given (the same object).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import {
  omahaRiverWhoContinuesBand,
  omahaRiverWhoContinuesQ,
  omahaRiverWhoContinuesShare,
  omahaRiverWhoContinuesSize,
  omahaRiverWhoContinuesSpot,
  type OmahaRiverWhoContinuesPosition,
} from './HorseOmahaRiverWhoContinues.js';
import tables from './HorseOmahaRiverWhoContinuesByPotTables.json' with { type: 'json' };

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const round4 = (n: number) => Math.round(n * 1e4) / 1e4;

interface BetCell {
  /** bets, bets answered (called or raised), mean share of the final pot when answered, its per-bet sd */
  n: number;
  ans: number;
  w: number;
  wsd: number;
  /** mean river net over the pot when the bet was folded to (the pot less what the house took) */
  fw: number;
}
interface CheckCell {
  /** checks, mean river net over the pot, its per-check sd */
  n: number;
  v: number;
  vsd: number;
}
const T = tables as unknown as {
  version: string;
  game: string;
  k: number;
  recordK: number;
  minParent: number;
  minFoldedTo: number;
  potEdgesBb: number[];
  bandMids: number[];
  pop: Record<string, { n: number; folds: number }>;
  bets: Record<string, BetCell>;
  checks: Record<string, CheckCell>;
};
export const OMAHA_RIVER_BY_POT_VERSION: string = T.version;
/** The one game this option prices. PLO5 and PLO6 are never added here: each needs its own table and its own grade. */
export const OMAHA_RIVER_BY_POT_GAME = 'plo4';
export const OMAHA_RIVER_BY_POT_EDGES_BB: readonly number[] = Object.freeze([...T.potEdgesBb]);

/** The middle of each band, where it is split in two (the stronger half is at or under it). */
export const OMAHA_RIVER_BY_POT_BAND_MIDS: readonly number[] = Object.freeze([...T.bandMids]);

/** The half of its band a q sits in: 'b1a' (stronger: at or under the band's middle) or 'b1b'; null outside the bands. */
export function omahaRiverByPotHalf(q: number): string | null {
  const band = omahaRiverWhoContinuesBand(q);
  if (!band) return null;
  const mid = OMAHA_RIVER_BY_POT_BAND_MIDS[Number(band.slice(1)) - 1];
  return fin(mid) ? `${band}${q <= mid ? 'a' : 'b'}` : null;
}

/** The pot class of a pot of `potBb` big blinds: 'p0' under the first edge, ... (an edge belongs to the class above). */
export function omahaRiverByPotClass(potBb: number): string | null {
  if (!fin(potBb) || !(potBb > 0)) return null;
  let i = 0;
  for (const e of OMAHA_RIVER_BY_POT_EDGES_BB) if (potBb >= e) i++;
  return `p${i}`;
}

export interface OmahaRiverByPotCells {
  band: string;
  half: string;
  size: 's' | 'm' | 'l';
  pot: string;
  /** the Horse's share when answered, its standard error, the cell's fold share and its standard error */
  w: number;
  wSe: number;
  f0: number;
  f0Se: number;
  /** the part of the pot the bet returned when it was folded to */
  fw: number;
  /** the check's part of the pot, its standard error; the showdown share (the in-position check) */
  v: number;
  vSe: number;
  c: number;
  /** answered bets and checks behind the deepest cell read */
  ans: number;
  checks: number;
}

/**
 * The measured cells of a PLO4 bet: band + size shrunk into half + size, into half + size + pot class, into half +
 * size + pot class + position; the check by band + position shrunk into half + position, into half + position + pot
 * class. Null where a parent is too thin to read, or the pot is not a positive number of big blinds.
 */
export function omahaRiverByPotCells(
  q: number,
  ratio: number,
  position: OmahaRiverWhoContinuesPosition,
  potBb: number
): OmahaRiverByPotCells | null {
  const band = omahaRiverWhoContinuesBand(q);
  const half = omahaRiverByPotHalf(q);
  const pot = omahaRiverByPotClass(potBb);
  if (!band || !half || !pot || !(ratio > 0)) return null;
  const size = omahaRiverWhoContinuesSize(ratio);
  const k = T.k;
  const p = T.bets[`${band}|${size}`];
  const pc = T.checks[`${band}|${position}`];
  const pi = T.checks[`${band}|ip`];
  if (
    !p ||
    !(p.ans >= T.minParent) ||
    !pc ||
    !(pc.n >= T.minParent) ||
    !pi ||
    !(pi.n >= T.minParent)
  )
    return null;
  let w = p.w;
  let fold = 1 - p.ans / p.n;
  let fw = p.n > p.ans && p.fw > 0 ? p.fw : 1;
  let ans = 0;
  let bets = 0;
  for (const key of [
    `${half}|${size}`,
    `${half}|${size}|${pot}`,
    `${half}|${size}|${pot}|${position}`,
  ]) {
    const cell = T.bets[key];
    if (!cell || !(cell.n > 0)) continue;
    w = (cell.ans * cell.w + k * w) / (cell.ans + k);
    fold = (cell.n - cell.ans + k * fold) / (cell.n + k);
    // what the house takes is capped, so a folded-to bet returns more of a large pot: read where it was measured
    if (cell.n - cell.ans >= T.minFoldedTo && cell.fw > 0) fw = cell.fw;
    ans = cell.ans;
    bets = cell.n;
  }
  const check = (pos: OmahaRiverWhoContinuesPosition, parent: CheckCell) => {
    let v = parent.v;
    let n = 0;
    for (const key of [`${half}|${pos}`, `${half}|${pos}|${pot}`]) {
      const g = T.checks[key];
      if (!g || !(g.n > 0)) continue;
      v = (g.n * g.v + k * v) / (g.n + k);
      n = g.n;
    }
    return { v, n };
  };
  const mine = check(position, pc);
  const inPosition = check('ip', pi);
  const f0 = clamp(fold, 0.01, 0.99);
  return {
    band,
    half,
    size,
    pot,
    w: clamp(w, 0, 1),
    wSe: Math.max(p.wsd, 0.1) / Math.sqrt(ans + k),
    f0,
    f0Se: Math.sqrt((f0 * (1 - f0)) / (bets + k)),
    fw: clamp(fw, 0.5, 1),
    v: mine.v,
    vSe: Math.max(pc.vsd, 0.1) / Math.sqrt(mine.n + k),
    c: clamp(inPosition.v, 0, 1),
    ans,
    checks: mine.n,
  };
}

/** His lifetime public river fold record by size (HorseMind.omahaStrongHandCheckRecordsOf), or null. */
export type OmahaRiverByPotRecord = {
  foldSmall?: { folds: number; opps: number } | null;
  foldBig?: { folds: number; opps: number } | null;
} | null;

/**
 * His fold to this bet and its standard error: the cell's fold share f0 moved by m = (F + k g) / (E + k g), F his
 * lifetime public river folds, E the folds the PLO4 population expects of the answers he gave (by the record's size
 * class), g that population's mean fold, k = the table's recordK answers (hard: the first option's Amendment A1
 * measured that a lifetime record does not predict the answer). No record: m = 1.
 */
export function omahaRiverByPotFold(
  cells: Pick<OmahaRiverByPotCells, 'f0' | 'f0Se'>,
  record: OmahaRiverByPotRecord
): { f: number; se: number; m: number; n: number } {
  const k = T.recordK;
  const share = (key: string): number | null => {
    const c = T.pop[key];
    return c && c.n >= T.minParent ? clamp(c.folds / c.n, 0.01, 0.99) : null;
  };
  let F = 0;
  let E = 0;
  let n = 0;
  const take = (c: { folds: number; opps: number } | null | undefined, p: number | null) => {
    if (!c || p === null || !fin(c.folds) || !fin(c.opps) || !(c.opps > 0) || c.folds < 0) return;
    F += Math.min(c.folds, c.opps);
    E += c.opps * p;
    n += c.opps;
  };
  take(record?.foldSmall, share('small'));
  take(record?.foldBig, share('big'));
  const g = n > 0 ? E / n : 0;
  const m = n > 0 && g > 0 ? (F + k * g) / (E + k * g) : 1;
  const f = clamp(cells.f0 * m, 0.01, 0.97);
  return { f, se: Math.hypot(Math.sqrt((f * (1 - f)) / (n + k)), cells.f0Se * m), m, n };
}

export interface OmahaRiverByPotVerdict {
  band: string | null;
  half: string | null;
  size: 's' | 'm' | 'l' | null;
  pot: string | null;
  q: number;
  /** his fold to this bet and its error; his record's multiplier (1: no record); the share against who continues */
  f: number;
  fSe: number;
  m: number;
  wAdj: number;
  /** EV(bet) - EV(check) and the margin it must clear, in chips */
  gain: number;
  margin: number;
  /** none: outside the bands or a thin cell; value: a value bet; stands: the bet beats the check; check: it does not */
  verdict: 'none' | 'value' | 'stands' | 'check';
}

/**
 * The price. Pure arithmetic on the table: `amount` is the bet (chips he can match), `bigBlind` turns the pot into
 * its class. No rake input: what the house takes is inside every measured cell (fw, w and v are chips returned).
 */
export function omahaRiverByPotPrice(input: {
  q: number;
  pot: number;
  amount: number;
  bigBlind: number;
  position: OmahaRiverWhoContinuesPosition;
  record?: OmahaRiverByPotRecord;
}): OmahaRiverByPotVerdict {
  const { q, pot: P, amount: B, bigBlind } = input;
  const none: OmahaRiverByPotVerdict = {
    band: null,
    half: null,
    size: null,
    pot: null,
    q: fin(q) ? round4(q) : NaN,
    f: NaN,
    fSe: NaN,
    m: NaN,
    wAdj: NaN,
    gain: NaN,
    margin: NaN,
    verdict: 'none',
  };
  if (!fin(q) || !(P > 0) || !(B > 0) || !fin(bigBlind) || !(bigBlind > 0)) return none;
  const cells = omahaRiverByPotCells(q, B / P, input.position, P / bigBlind);
  if (!cells) return none;
  const fold = omahaRiverByPotFold(cells, input.record ?? null);
  const f = fold.f;
  const fSe = Math.max(0, fold.se);
  const gainAt = (w: number, ff: number): number => {
    const wa = omahaRiverWhoContinuesShare(cells, w, ff);
    return ff * P * cells.fw + (1 - ff) * (wa * (P + 2 * B) - B) - cells.v * P;
  };
  const wAdj = omahaRiverWhoContinuesShare(cells, cells.w, f);
  const base = {
    band: cells.band,
    half: cells.half,
    size: cells.size,
    pot: cells.pot,
    q: round4(q),
    f: round4(f),
    fSe: round4(fSe),
    m: round4(fold.m),
    wAdj: round4(wAdj),
  };
  if (wAdj > 0.5) return { ...base, gain: NaN, margin: NaN, verdict: 'value' };
  const gain = gainAt(cells.w, f);
  const dW =
    Math.abs(
      gainAt(clamp(cells.w + cells.wSe, 0, 1), f) - gainAt(clamp(cells.w - cells.wSe, 0, 1), f)
    ) / 2;
  const dF =
    Math.abs(
      gainAt(cells.w, clamp(f + fSe, 0.01, 0.97)) - gainAt(cells.w, clamp(f - fSe, 0.01, 0.97))
    ) / 2;
  const dV = cells.vSe * P;
  const margin = Math.hypot(dW, dF, dV);
  return {
    ...base,
    gain: round4(gain),
    margin: round4(margin),
    verdict: gain > margin ? 'stands' : 'check',
  };
}

export interface OmahaRiverByPotReaders {
  /** his lifetime public river fold record by size (HorseMind.omahaStrongHandCheckRecordsOf), or null */
  record: (opponent: SeatPlayer) => OmahaRiverByPotRecord;
}

export interface OmahaRiverByPotResult {
  decision: HorseDecision;
  changed: boolean;
  verdict?: OmahaRiverByPotVerdict;
}

/**
 * The option's one entry. Every decision that is not a PLO4 bet in the spot is returned as given (the same object):
 * a PLO5 or PLO6 decision never reaches the price.
 */
export function omahaRiverWhoContinuesByPotRule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  enabled: boolean,
  readers: OmahaRiverByPotReaders
): OmahaRiverByPotResult {
  const same: OmahaRiverByPotResult = { decision, changed: false };
  if (enabled !== true || (decision.action !== 'bet' && decision.action !== 'all_in')) return same;
  try {
    if (String(gs.gameVariant ?? '').toLowerCase() !== OMAHA_RIVER_BY_POT_GAME) return same;
    const spot = omahaRiverWhoContinuesSpot(hero, gs);
    if (!spot) return same;
    const raw = decision.action === 'all_in' ? hero.stack : decision.amount;
    if (!fin(raw) || !(raw > 0)) return same;
    const amount = Math.min(raw, hero.stack, spot.opponent.stack);
    if (!(amount > 0)) return same;
    const bigBlind = Number(gs.bigBlind);
    if (!fin(bigBlind) || !(bigBlind > 0)) return same;
    const q = omahaRiverWhoContinuesQ(
      hero.cards as Card[],
      gs.communityCards as Card[],
      (hero.knownDeadCards ?? []) as Card[]
    );
    if (q === null || omahaRiverWhoContinuesBand(q) === null) return same;
    let record: OmahaRiverByPotRecord = null;
    try {
      record = readers.record(spot.opponent);
    } catch {
      record = null;
    }
    const verdict = omahaRiverByPotPrice({
      q,
      pot: gs.pot,
      amount,
      bigBlind,
      position: spot.position,
      record,
    });
    if (verdict.verdict !== 'check') return { ...same, verdict };
    const checked: HorseDecision = { ...decision, action: 'check' };
    delete checked.amount;
    return { decision: checked, changed: true, verdict };
  } catch {
    return same;
  }
}
