/**
 * THE RIVER OPENING BET IS PRICED ON WHO CONTINUES (PLO lead-24 worker omahabluff25, 2026-12-22).
 * omahaRiverOpeningBetIsPricedOnWhoContinues, default OFF (read `=== true`), switchable live, scopable per game.
 *
 * THE DEFECT (docs/horse-root-causes.d/the-river-bluff-classifier-looked-only-at-wins-under-half-when-called.md). The
 * river opening price (HorseOmahaRiverOpeningBet.ts) builds every input of EV(bet) - EV(check) from a model: his range
 * from people's shown hands, "he folds the weakest share of that range", and his fold from his lifetime record
 * shrunk to people's population. A bet is called a bluff whenever the model's Horse wins under half when called, and
 * its margin covers only the fold rate's sampling error. Nothing compared those inputs with what really happened.
 * Audit omahariver25 (Horse opponents, every card known, PLO4 cash): 93% of the bluff rules' river bets held a pair
 * or better; the middling ones lost 8.8 +/- 1.6 bb a bet against the check, the very weak hands broke even and the
 * strong hands gained. On the recorded bets of Dec 15-21 the price put the fold to a bet over 3/4 pot at 0.70 where
 * 0.55 really folded, and the lifetime record did not predict the answer at all.
 *
 * WHAT THIS DOES. PLO4, PLO5 and PLO6 cash (high only, one board, no bomb pot, never a tournament), heads-up river,
 * nothing to call, the Horse's first river action: a BET that reaches the end of the river opening rules (the
 * brain's, or one a live bluff rule made) is priced on measured outcomes and becomes the CHECK when the price, its
 * errors included, does not say the bet beats the check. It never makes a bet, a raise, a call or a fold.
 *
 *   q   = the exact share of his holdings (the deck less the board, the Horse's cards and the known dead cards) that
 *         beat the Horse's hand: the hand's class relative to the nuts on this board.
 *   The measured bands of q are (.10,.30], (.30,.50], (.50,.70], (.70,.85]. Outside them the option does nothing:
 *   strong hands (q <= .10) and very weak hands (q > .85, the true bluffs) keep every bet they make.
 *   w   = the Horse's share of the final pot when its bet was ANSWERED (called or raised), from the chips the hand
 *         really returned; f0 = the share of those bets folded to (game, band, size, position);
 *   v   = the part of the pot a CHECK really returned (game, band, position); c the same where the check ended the
 *         hand (in position): the showdown share.
 *   Cells are public actions and outcomes; the betting Horse's own cards place its own decision in a band and are
 *   used for nothing else (scripts/ops/horse-audit-own-cards.mjs rule 3); no opponent's unshown card is read; every
 *   opponent is counted, with no person/Horse label (HorseOmahaRiverWhoContinuesTables.json, fit by
 *   server/scripts/omaha-river-who-continues-fit.ts). Each cell shrinks to its parent by k answers.
 *   f   = HIS fold to this bet: the cell's f0 moved by his own public river record, shrunk hard to the population
 *         of his game (omahaRiverWhoContinuesFold).
 *   WHO CONTINUES AGAINST HIS FOLD. The cell holds W = w (1 - f0), the hands that continue and lose to the Horse, and
 *   Bf = max(0, (1 - c) - (1 - f0)(1 - w)), the folded hands that were better. A player who folds more than the cell
 *   (f > f0) folds hands of W first; one who folds less continues with hands of Bf first. w' = W' / (1 - f).
 *   VALUE BET: w' > 0.5: nothing changes.
 *   ELSE gain = f fw P + (1 - f)(w' (P + 2B) - B) - v P (fw: the part of the pot a folded-to bet returned); the
 *   bet stands only when gain > margin, the root sum of squares of the gain's move over one standard error of w,
 *   of v and of f. Otherwise the check.
 *
 * No hand category, no fixed frequency, no random draw, nothing keyed on an account, a name or a person/Horse flag.
 * Pure: no telemetry, no state. Off, or outside the spot, it returns the decision it was given (the same object).
 */
import type { Card, HorseDecision, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { createOmahaHiBoardScorer, scoreOmahaHiPartial } from './HorseEval.js';
import { PairSet, countHoldingsWithout, withSixCardCount } from './HorseOmahaFacingBetEv.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import tables from './HorseOmahaRiverWhoContinuesTables.json' with { type: 'json' };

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
  k: number;
  recordK: number;
  minParent: number;
  bandEdges: number[];
  sizeEdges: number[];
  pop: Record<string, { n: number; folds: number }>;
  bets: Record<string, BetCell>;
  checks: Record<string, CheckCell>;
};
export const OMAHA_RIVER_WHO_CONTINUES_VERSION: string = T.version;
export const OMAHA_RIVER_WHO_CONTINUES_BAND_EDGES: readonly number[] = Object.freeze([
  ...T.bandEdges,
]);
export const OMAHA_RIVER_WHO_CONTINUES_SIZE_EDGES: readonly number[] = Object.freeze([
  ...T.sizeEdges,
]);
export const OMAHA_RIVER_WHO_CONTINUES_GAMES: readonly string[] = Object.freeze([
  'plo4',
  'plo5',
  'plo6',
]);

export type OmahaRiverWhoContinuesPosition = 'ip' | 'oop';

/** The band of q: 'b1'.. (edges lo exclusive, hi inclusive), or null outside every measured band. */
export function omahaRiverWhoContinuesBand(q: number): string | null {
  const e = OMAHA_RIVER_WHO_CONTINUES_BAND_EDGES;
  if (!fin(q)) return null;
  for (let i = 0; i + 1 < e.length; i++) if (q > e[i] && q <= e[i + 1]) return `b${i + 1}`;
  return null;
}
/** The size class of a bet of `ratio` x pot: 's' up to the first edge, 'm' up to the second, 'l' above. */
export function omahaRiverWhoContinuesSize(ratio: number): 's' | 'm' | 'l' {
  const e = OMAHA_RIVER_WHO_CONTINUES_SIZE_EDGES;
  return ratio <= e[0] ? 's' : ratio <= e[1] ? 'm' : 'l';
}

const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const RANKS = '23456789TJQKA';
const DECK: Card[] = SUITS.flatMap((s) => [...RANKS].map((r) => ({ rank: r, suit: s }) as Card));
const ck = (c: Card) =>
  `${String(c.rank).toUpperCase().replace('10', 'T')}${String(c.suit).toLowerCase()[0]}`;
const choose = (n: number, k: number): number => {
  if (k < 0 || k > n) return 0;
  let o = 1;
  for (let i = 1; i <= k; i++) o = (o * (n - k + i)) / i;
  return Math.round(o);
};

/**
 * q: the exact share of his holdings of `hole.length` cards, drawn from the deck less the board, the Horse's cards
 * and `dead`, whose best hand on this river board strictly beats the Horse's. One count of holdings, no sampling.
 * Null when the cards are not a legal 4, 5 or 6 card Omaha hand on a five-card board.
 */
export function omahaRiverWhoContinuesQ(hole: Card[], board: Card[], dead: Card[]): number | null {
  if (!Array.isArray(hole) || !Array.isArray(board) || board.length !== 5) return null;
  const n = hole.length;
  if (n !== 4 && n !== 5 && n !== 6) return null;
  const gone = new Set([...board, ...hole, ...(Array.isArray(dead) ? dead : [])].map(ck));
  if (new Set([...board, ...hole].map(ck)).size !== board.length + n) return null;
  const V = DECK.filter((c) => !gone.has(ck(c)));
  const m = V.length;
  if (m < n + 1) return null;
  const sH = scoreOmahaHiPartial(hole, board);
  const fast = createOmahaHiBoardScorer();
  fast.setBoard(board);
  const bar = new PairSet(m);
  const two: Card[] = [V[0], V[0]];
  for (let i = 0; i < m; i++)
    for (let j = i + 1; j < m; j++) {
      two[0] = V[i];
      two[1] = V[j];
      if (fast.score(two) > sH) bar.add(i, j);
    }
  const atOrBelow =
    n === 6
      ? withSixCardCount(() => countHoldingsWithout(m, n, bar))
      : countHoldingsWithout(m, n, bar);
  const tot = choose(m, n);
  if (!(tot > 0)) return null;
  return clamp(1 - atOrBelow / tot, 0, 1);
}

export interface OmahaRiverWhoContinuesCells {
  band: string;
  size: 's' | 'm' | 'l';
  /** the Horse's share when answered, its standard error, the cell's fold share */
  w: number;
  wSe: number;
  f0: number;
  /** the check's part of the pot, its standard error; the showdown share */
  v: number;
  vSe: number;
  c: number;
  /** the standard error of f0 */
  f0Se: number;
  /** the part of the pot the bet returned when it was folded to */
  fw: number;
  /** answered bets and checks behind the deepest cell read */
  ans: number;
  checks: number;
}

/**
 * The measured cells of a bet: game + band + size + position shrunk to game + band + size, shrunk to band + size (all
 * games); the check by game + band + position shrunk to band + position. Null where a parent is too thin to read.
 */
export function omahaRiverWhoContinuesCells(
  variant: string,
  q: number,
  ratio: number,
  position: OmahaRiverWhoContinuesPosition
): OmahaRiverWhoContinuesCells | null {
  const game = String(variant ?? '').toLowerCase();
  if (!OMAHA_RIVER_WHO_CONTINUES_GAMES.includes(game)) return null;
  const band = omahaRiverWhoContinuesBand(q);
  if (!band || !(ratio > 0)) return null;
  const size = omahaRiverWhoContinuesSize(ratio);
  const k = T.k;
  const p = T.bets[`all|${band}|${size}`];
  const pc = T.checks[`all|${band}|${position}`];
  const pi = T.checks[`all|${band}|ip`];
  if (!p || !(p.ans >= T.minParent) || !pc || !(pc.n >= T.minParent) || !pi || !(pi.n > 0))
    return null;
  let w = p.w;
  let fold = 1 - p.ans / p.n;
  let ans = 0;
  let bets = 0;
  for (const key of [`${game}|${band}|${size}`, `${game}|${band}|${size}|${position}`]) {
    const cell = T.bets[key];
    if (!cell || !(cell.n > 0)) continue;
    w = (cell.ans * cell.w + k * w) / (cell.ans + k);
    fold = (cell.n - cell.ans + k * fold) / (cell.n + k);
    ans = cell.ans;
    bets = cell.n;
  }
  const g = T.checks[`${game}|${band}|${position}`];
  const v = g && g.n > 0 ? (g.n * g.v + k * pc.v) / (g.n + k) : pc.v;
  const gi = T.checks[`${game}|${band}|ip`];
  const c = gi && gi.n > 0 ? (gi.n * gi.v + k * pi.v) / (gi.n + k) : pi.v;
  const checks = g && g.n > 0 ? g.n : 0;
  return {
    band,
    size,
    w: clamp(w, 0, 1),
    wSe: Math.max(p.wsd, 0.1) / Math.sqrt(ans + k),
    f0: clamp(fold, 0.01, 0.99),
    f0Se: Math.sqrt((clamp(fold, 0.01, 0.99) * (1 - clamp(fold, 0.01, 0.99))) / (bets + k)),
    fw: p.n > p.ans && p.fw > 0 ? clamp(p.fw, 0.5, 1) : 1,
    v,
    vSe: Math.max(pc.vsd, 0.1) / Math.sqrt(checks + k),
    c: clamp(c, 0, 1),
    ans,
    checks,
  };
}

export interface OmahaRiverWhoContinuesVerdict {
  band: string | null;
  size: 's' | 'm' | 'l' | null;
  q: number;
  /** his fold to this bet and its error; the Horse's share against the hands that continue against HIS fold */
  f: number;
  fSe: number;
  /** his record's multiplier on the population fold (1: no record) */
  m: number;
  wAdj: number;
  /** EV(bet) - EV(check) and the margin it must clear, in chips */
  gain: number;
  margin: number;
  /** none: outside the bands or a thin cell; value: a value bet; stands: the bet beats the check; check: it does not */
  verdict: 'none' | 'value' | 'stands' | 'check';
}

/** The Horse's share against the hands that continue when he folds f in place of the cell's f0. */
export function omahaRiverWhoContinuesShare(
  cells: Pick<OmahaRiverWhoContinuesCells, 'w' | 'f0' | 'c'>,
  w: number,
  f: number
): number {
  const f0 = cells.f0;
  const W = w * (1 - f0);
  const Bf = clamp(1 - cells.c - (1 - f0) * (1 - w), 0, f0);
  const W2 = f >= f0 ? Math.max(0, W - (f - f0)) : W + Math.max(0, f0 - f - Bf);
  return f < 1 ? clamp(W2 / (1 - f), 0, 1) : 0;
}

/**
 * The price. Pure arithmetic on the table: `amount` is the bet (chips he can match), `record` / `record6` his public
 * river record. No rake input: what the house takes is inside every measured cell (fw, w and v are chips returned).
 */
export function omahaRiverWhoContinuesPrice(input: {
  variant: string;
  q: number;
  pot: number;
  amount: number;
  position: OmahaRiverWhoContinuesPosition;
  /** his public river record (PLO4/PLO5 by size; PLO6 one class), or null */
  record?: ReturnType<OmahaRiverWhoContinuesReaders['record']>;
  record6?: ReturnType<OmahaRiverWhoContinuesReaders['record6']>;
}): OmahaRiverWhoContinuesVerdict {
  const { q, pot: P, amount: B } = input;
  const none: OmahaRiverWhoContinuesVerdict = {
    band: null,
    size: null,
    q: fin(q) ? round4(q) : NaN,
    f: NaN,
    fSe: NaN,
    m: NaN,
    wAdj: NaN,
    gain: NaN,
    margin: NaN,
    verdict: 'none',
  };
  if (!fin(q) || !(P > 0) || !(B > 0)) return none;
  const cells = omahaRiverWhoContinuesCells(input.variant, q, B / P, input.position);
  if (!cells) return none;
  const fold = omahaRiverWhoContinuesFold(
    input.variant,
    cells,
    input.record ?? null,
    input.record6 ?? null
  );
  const f = fold.f;
  const fSe = Math.max(0, fold.se);
  const gainAt = (w: number, ff: number): number => {
    const wa = omahaRiverWhoContinuesShare(cells, w, ff);
    return ff * P * cells.fw + (1 - ff) * (wa * (P + 2 * B) - B) - cells.v * P;
  };
  const wAdj = omahaRiverWhoContinuesShare(cells, cells.w, f);
  const base = {
    band: cells.band,
    size: cells.size,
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

export interface OmahaRiverWhoContinuesSpot {
  opponent: SeatPlayer;
  position: OmahaRiverWhoContinuesPosition;
}
const WAGERS = new Set(['bet', 'raise', 'all_in']);

/**
 * The spot, or null: PLO4/PLO5/PLO6 high cash, one board, no bomb pot, heads-up river, nothing to call, the Horse's
 * first river action (he checked to the Horse, or nobody has acted). Public information only.
 */
export function omahaRiverWhoContinuesSpot(
  hero: SeatPlayer,
  gs: HorseGameStateV2
): OmahaRiverWhoContinuesSpot | null {
  try {
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    if (!OMAHA_RIVER_WHO_CONTINUES_GAMES.includes(variant)) return null;
    if (String(gs.stage ?? '') !== 'river') return null;
    if (omahaIsTournamentMode(gs)) return null;
    if (
      gs.variantRules?.splitLow8OrBetter ||
      (gs.boardCount ?? 1) !== 1 ||
      (gs.communityCards2?.length ?? 0) > 0 ||
      (gs.communityCards3?.length ?? 0) > 0 ||
      gs.bombPot === true ||
      gs.allInOrFold === true ||
      gs.wagersCapped === true ||
      gs.bettingStructure === 'fixed_limit'
    )
      return null;
    if ((gs.communityCards ?? []).length !== 5) return null;
    if (!Array.isArray(hero.cards) || hero.cards.length !== Number(variant[3])) return null;
    if (hero.is_folded || hero.is_all_in || !(hero.stack > 0)) return null;
    const toCall = Number.isFinite(gs.toCall)
      ? Math.max(0, gs.toCall as number)
      : Math.max(0, (gs.currentBet || 0) - (Number.isFinite(hero.bet) ? hero.bet : 0));
    if (toCall > 0.005) return null;
    if (!Number.isFinite(gs.pot) || !(gs.pot > 0)) return null;
    const live = (gs.players ?? []).filter(
      (p) => p.seat !== hero.seat && !p.is_folded && !p.is_sitting_out
    );
    if (live.length !== 1) return null;
    const opponent = live[0];
    if (opponent.is_all_in || !(opponent.stack > 0)) return null;
    const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
    const river = history.filter((a) => String(a.stage) === 'river');
    if (river.some((a) => WAGERS.has(String(a.action)))) return null;
    const heCheck = river.some((a) => a.seat === opponent.seat && String(a.action) === 'check');
    if (!heCheck && river.length > 0) return null;
    return { opponent, position: heCheck ? 'ip' : 'oop' };
  } catch {
    return null;
  }
}

export interface OmahaRiverWhoContinuesReaders {
  /** PLO4/PLO5: his lifetime public river fold record by size (HorseMind.omahaStrongHandCheckRecordsOf), or null */
  record: (opponent: SeatPlayer) => {
    foldSmall?: { folds: number; opps: number } | null;
    foldBig?: { folds: number; opps: number } | null;
  } | null;
  /** PLO6: his public answers to river aggression (HorseMind.riverBetFoldRecordOf), or null */
  record6: (opponent: SeatPlayer) => { folds: number; opps: number; prior?: number } | null;
}

/**
 * His fold to this bet and its standard error. The POPULATION is the cell's own fold share f0 (everyone who answered
 * such a bet in this game, band, size and position in the fit window; no label). His own public river record moves
 * it by m = (F + k g) / (E + k g): F his folds, E the folds the population of his game expects of the answers he
 * gave (by the record's size class; PLO6: one class), g the population's mean fold, k = the table's recordK answers.
 * recordK is large on purpose (HARD shrinkage): measured on 8,193 recorded bets (Dec 15-21) a lifetime record did
 * not predict the answer (Brier 0.2447 at k = 75.9, 0.2245 at k = 3,000, 0.2241 with no record at all): the stored
 * records ran 1.38 times the folds of the fit window. No record: m = 1.
 */
export function omahaRiverWhoContinuesFold(
  variant: string,
  cells: Pick<OmahaRiverWhoContinuesCells, 'f0' | 'f0Se'>,
  record: ReturnType<OmahaRiverWhoContinuesReaders['record']>,
  record6: ReturnType<OmahaRiverWhoContinuesReaders['record6']>
): { f: number; se: number; m: number; n: number } {
  const game = String(variant ?? '').toLowerCase();
  const k = T.recordK;
  const share = (key: string): number | null => {
    const c = T.pop[key];
    return c && c.n >= T.minParent ? clamp(c.folds / c.n, 0.01, 0.99) : null;
  };
  let F = 0;
  let E = 0;
  let n = 0;
  let g = 0;
  const take = (c: { folds: number; opps: number } | null | undefined, p: number | null) => {
    if (!c || p === null || !fin(c.folds) || !fin(c.opps) || !(c.opps > 0) || c.folds < 0) return;
    F += Math.min(c.folds, c.opps);
    E += c.opps * p;
    n += c.opps;
  };
  if (game === 'plo6') {
    const p = share('plo6|all');
    take(record6, p);
    g = p ?? 0;
  } else {
    const ps = share(`${game}|small`);
    const pb = share(`${game}|big`);
    take(record?.foldSmall, ps);
    take(record?.foldBig, pb);
    g = n > 0 ? E / n : 0;
  }
  const m = n > 0 && g > 0 ? (F + k * g) / (E + k * g) : 1;
  const f = clamp(cells.f0 * m, 0.01, 0.97);
  return {
    f,
    se: Math.hypot(Math.sqrt((f * (1 - f)) / (n + k)), cells.f0Se * m),
    m,
    n,
  };
}

export interface OmahaRiverWhoContinuesResult {
  decision: HorseDecision;
  changed: boolean;
  verdict?: OmahaRiverWhoContinuesVerdict;
}

/**
 * The option's one entry. Every decision that is not a bet in the spot is returned as given (the same object).
 */
export function omahaRiverWhoContinuesRule(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  enabled: boolean,
  readers: OmahaRiverWhoContinuesReaders
): OmahaRiverWhoContinuesResult {
  const same: OmahaRiverWhoContinuesResult = { decision, changed: false };
  if (enabled !== true || (decision.action !== 'bet' && decision.action !== 'all_in')) return same;
  try {
    const spot = omahaRiverWhoContinuesSpot(hero, gs);
    if (!spot) return same;
    const raw = decision.action === 'all_in' ? hero.stack : decision.amount;
    if (!fin(raw) || !(raw > 0)) return same;
    const amount = Math.min(raw, hero.stack, spot.opponent.stack);
    if (!(amount > 0)) return same;
    const q = omahaRiverWhoContinuesQ(
      hero.cards as Card[],
      gs.communityCards as Card[],
      (hero.knownDeadCards ?? []) as Card[]
    );
    if (q === null || omahaRiverWhoContinuesBand(q) === null) return same;
    const variant = String(gs.gameVariant ?? '').toLowerCase();
    let record: ReturnType<OmahaRiverWhoContinuesReaders['record']> = null;
    let record6: ReturnType<OmahaRiverWhoContinuesReaders['record6']> = null;
    try {
      if (variant === 'plo6') record6 = readers.record6(spot.opponent);
      else record = readers.record(spot.opponent);
    } catch {
      record = null;
      record6 = null;
    }
    const verdict = omahaRiverWhoContinuesPrice({
      variant,
      q,
      pot: gs.pot,
      amount,
      position: spot.position,
      record,
      record6,
    });
    if (verdict.verdict !== 'check') return { ...same, verdict };
    const checked: HorseDecision = { ...decision, action: 'check' };
    delete checked.amount;
    return { decision: checked, changed: true, verdict };
  } catch {
    return same;
  }
}
