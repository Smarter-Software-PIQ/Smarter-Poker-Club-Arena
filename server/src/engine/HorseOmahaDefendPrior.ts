/**
 * THE DEFENDED FACING-BET PRICE (omahaFacingBetIsDefendedAtIndifference; PLO lead-17 worker defend-v1, 2026-12-10).
 * Pure arithmetic: no telemetry, no opponent memory of its own (the caller passes the bettor's lifetime counts), no
 * draw and no clock. PLO4/PLO5 cash, turn and river, heads-up, facing a bet or raise. Default OFF. The cells are
 * measured on PEOPLE's shown wagers; the rule itself never asks whether the bettor is a person or a Horse (owner
 * rule 8, law anOmahaRuleNeverKeysOnPersonVsHorse).
 *
 * WHY. The call-or-fold facing a person's turn or river wager is priced on a guess of how much of his betting range
 * is value. Both guesses in service failed on evidence: the pooled people tables are 60 to 74% one player's old
 * play, and the fixed population model folded about 70% to bets, which a bettor beats by betting. Every attempt to
 * read the individual bettor's current style quickly failed out of sample (read-v3 2026-12-09: a player's public
 * frequencies do not predict what he shows when called; only the wager's own street and size do, and, slowly, his
 * own long-run shown record).
 *
 * THE DESIGN, three steps.
 *  1. THE PRIOR: people's shown composition of this street, line (first bet / fires again / raise / check-raise) and
 *     bet size, EACH PLAYER COUNTED ONCE: a player's weight in a cell is his shown wagers capped at the largest cap
 *     that leaves nobody above OMAHA_DEFEND_TOP_WEIGHT of the cell (omahaDefendCappedWeights). A cell that cannot
 *     satisfy it, or is thinner than the minimums, is REFUSED and its parent answers (size pooled, then the line
 *     pooled within bets or within raises; a raise never borrows a bet cell). A player's own share enters at its raw
 *     value: nothing is shrunk toward the group, the balanced share or anything else (the earlier per-player tables
 *     failed because shrinking made every raise line look bluffier). The cell carries the standard error of its
 *     share over players (delete-one-player jackknife).
 *  2. THE PLAYER: only his long-run lifetime shown record (the lifetime HUD packet's vs.* counts: every wager of
 *     the street and kind in a hand he showed down, raises included), and only once that record differs from
 *     people's rate in the same unit by more than OMAHA_DEFEND_BAND_SE standard errors with at least
 *     OMAHA_DEFEND_RECORD_MIN_SHOWN shown wagers. Then his own raw rate over people's rate multiplies the prior and
 *     its own sampling error is the band. Below that: no per-player adjustment at all.
 *  3. THE DECISION: the verdict (equity of the Horse's actual hand against the estimated betting range, against the
 *     price) at both edges of the estimate's band. Call where both edges call, fold where both fold. Where the band
 *     STRADDLES break-even the estimate cannot tell, so neither answer is the default: the Horse defends at the
 *     price-indifference frequency (the share of its range that must continue so that a pure bluff shows no profit:
 *     1 - risk / (risk + reward) of the wager), and WHICH hands continue is decided from the top down by the hand's
 *     rank within the Horse's own range at that node: its equity against every holding with its own cards removed
 *     (hand strength and blockers in one exact count), placed on the measured distribution of that number over the
 *     Horses' hands at such a node. No random number is drawn: the same hand at the same node gives the same answer.
 *
 * THE GAP, stated (docs/horse-option-authority.d/omahaFacingBetIsDefendedAtIndifference.md): the Horse's exact range
 * at a node (every holding replayed through its own earlier decisions of the hand) is not computable inside a
 * decision: 178,365 four-card or 1,533,939 five-card holdings, each needing the earlier decide calls. The range is
 * therefore the MEASURED distribution of the Horses' hand strength at nodes of the same game, street and kind of
 * wager (real dealt Horse hands facing a turn or river wager), not the range on this exact board and line.
 *
 * Identity never enters: the same arithmetic for every person.
 */
import { OMAHA_DEFEND_PRIOR_DATA } from './HorseOmahaDefendPrior.data.js';
import {
  OMAHA_EV_UNKNOWN_READ,
  omahaBetSizeBucket,
  type OmahaFacingBetEvRead,
} from './HorseOmahaFacingBetEv.js';

/** No player may weigh more than this share of a cell. */
export const OMAHA_DEFEND_TOP_WEIGHT = 0.3;
/** A cell is served only with at least this many players (removing any one must still satisfy the cap). */
export const OMAHA_DEFEND_MIN_PLAYERS = 5;
/** A cell is served only with at least this many shown wagers. */
export const OMAHA_DEFEND_MIN_SHOWN = 20;
/** The band of an estimate: this many standard errors each side; also the bar his own record must clear. */
export const OMAHA_DEFEND_BAND_SE = 2;
/** His lifetime shown record is read only from this many shown wagers of the street and kind. */
export const OMAHA_DEFEND_RECORD_MIN_SHOWN = 30;
/** The non-value share priced stays inside [0, this]. */
export const OMAHA_DEFEND_MAX_SHARE = 0.95;

export type OmahaDefendLine = 'first' | 'again' | 'raise' | 'checkraise';
export type OmahaDefendKind = 'bet' | 'raise';
export const omahaDefendKindOf = (line: OmahaDefendLine): OmahaDefendKind =>
  line === 'raise' || line === 'checkraise' ? 'raise' : 'bet';

/**
 * EACH PLAYER ONCE: the weights of a cell's players, w = min(shown, cap) with the largest cap that leaves the heaviest
 * player at or below OMAHA_DEFEND_TOP_WEIGHT of the cell. Null when no cap can (fewer players than 1 / top weight).
 */
export function omahaDefendCappedWeights(shown: readonly number[]): number[] | null {
  const ns = shown.map((n) => (Number.isFinite(n) && n > 0 ? n : 0));
  const live = ns.filter((n) => n > 0);
  if (live.length * OMAHA_DEFEND_TOP_WEIGHT < 1 - 1e-12) return null;
  const top = Math.max(...live);
  const shareAt = (cap: number): number => {
    let sum = 0;
    for (const n of live) sum += Math.min(n, cap);
    return Math.min(top, cap) / sum;
  };
  let cap = top;
  if (shareAt(top) > OMAHA_DEFEND_TOP_WEIGHT + 1e-12) {
    // the share of the heaviest player never falls as the cap rises: bisect the largest cap that satisfies it
    let lo = Math.min(...live);
    let hi = top;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (shareAt(mid) <= OMAHA_DEFEND_TOP_WEIGHT) lo = mid;
      else hi = mid;
    }
    cap = lo;
  }
  return ns.map((n) => Math.min(n, cap));
}

export interface OmahaDefendPlayerCounts {
  /** his shown wagers of the cell */
  n: number;
  /** of them, per component (e.g. non-value; or non-core, middle, bottom) */
  k: readonly number[];
}
export interface OmahaDefendCellFit {
  players: number;
  shown: number;
  /** the heaviest player's share of the cell's weight */
  topWeight: number;
  /** the weighted share per component: each player's own raw share, weighted by his capped weight */
  share: number[];
  /** the standard error of each share over players (delete-one-player jackknife, cap recomputed) */
  se: number[];
}

function weightedShares(
  players: readonly OmahaDefendPlayerCounts[],
  comps: number
): { share: number[]; topWeight: number } | null {
  const w = omahaDefendCappedWeights(players.map((p) => p.n));
  if (!w) return null;
  const sum = w.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  const share: number[] = [];
  for (let j = 0; j < comps; j++) {
    let s = 0;
    // NO SHRINKAGE: his own raw share k / n, exactly
    for (let i = 0; i < players.length; i++)
      if (players[i]!.n > 0) s += w[i]! * ((players[i]!.k[j] ?? 0) / players[i]!.n);
    share.push(s / sum);
  }
  return { share, topWeight: Math.max(...w) / sum };
}

/**
 * THE CELL: the each-player-once share of every component and its standard error over players. Null (the cell is
 * REFUSED, its parent answers) with fewer than OMAHA_DEFEND_MIN_PLAYERS players, fewer than OMAHA_DEFEND_MIN_SHOWN
 * shown wagers, or when the cap cannot be satisfied.
 */
export function omahaDefendCellFit(
  input: readonly OmahaDefendPlayerCounts[],
  comps: number
): OmahaDefendCellFit | null {
  const players = input.filter((p) => Number.isFinite(p.n) && p.n > 0);
  const shown = players.reduce((a, p) => a + p.n, 0);
  if (players.length < OMAHA_DEFEND_MIN_PLAYERS || shown < OMAHA_DEFEND_MIN_SHOWN) return null;
  const full = weightedShares(players, comps);
  if (!full || full.topWeight > OMAHA_DEFEND_TOP_WEIGHT + 1e-9) return null;
  const m = players.length;
  const loo: number[][] = [];
  for (let i = 0; i < m; i++) {
    const rest = weightedShares(
      players.filter((_, x) => x !== i),
      comps
    );
    if (!rest) return null;
    loo.push(rest.share);
  }
  const se: number[] = [];
  for (let j = 0; j < comps; j++) {
    const mean = loo.reduce((a, r) => a + r[j]!, 0) / m;
    const ss = loo.reduce((a, r) => a + (r[j]! - mean) ** 2, 0);
    se.push(Math.sqrt(((m - 1) / m) * ss));
  }
  return { players: m, shown, topWeight: full.topWeight, share: full.share, se };
}

/**
 * The bettor's line from the public action log: a raise after he checked this street is a check-raise; a bet after he
 * bet or raised the street before fires again; otherwise the first bet.
 */
export function omahaDefendLineOf(
  history:
    | ReadonlyArray<{ stage?: unknown; seat?: number; action?: string; amount?: number }>
    | null
    | undefined,
  street: 'turn' | 'river',
  seat: number,
  isRaise: boolean
): OmahaDefendLine {
  const prev = street === 'river' ? 'turn' : 'flop';
  let checkedHere = false;
  let wageredBefore = false;
  for (const a of history ?? []) {
    if (!a || a.seat !== seat) continue;
    const stage = String(a.stage);
    if (stage === street && a.action === 'check') checkedHere = true;
    if (
      stage === prev &&
      (a.action === 'bet' || a.action === 'raise' || a.action === 'all_in') &&
      Number(a.amount) > 0
    )
      wageredBefore = true;
  }
  if (isRaise) return checkedHere ? 'checkraise' : 'raise';
  return wageredBefore ? 'again' : 'first';
}

export interface OmahaDefendCell {
  /** the served cell's key and how many parents were climbed (0: the cell itself) */
  key: string;
  level: number;
  players: number;
  shown: number;
  topWeight: number;
  /** the share of his wagers outside the price's value region (turn: every non-value holding; river: not core) */
  nonValue: number;
  se: number;
  /** river only: the split of the non-value share (middle + bottom = nonValue) */
  middle?: number;
  bottom?: number;
}
type CellRow = {
  players: number;
  shown: number;
  topWeight: number;
  nonValue: number;
  se: number;
  middle?: number;
  bottom?: number;
};

/** The size key of a bet cell ('over' reads 'big', as every people cell does). */
export function omahaDefendSizeOf(potFrac: number): 'under40' | 'mid' | 'big' {
  const b = omahaBetSizeBucket(potFrac);
  return b === 'over' ? 'big' : b;
}

/** The keys a wager reads, finest first. A raise never reads a bet cell and a bet never a raise cell. */
export function omahaDefendCellKeys(
  street: 'turn' | 'river',
  line: OmahaDefendLine,
  potFrac: number
): string[] {
  if (omahaDefendKindOf(line) === 'raise')
    return [`${street}|${line}|hu`, `${street}|anyraise|hu`, `${street}|anyraise|all`];
  return [
    `${street}|${line}|${omahaDefendSizeOf(potFrac)}`,
    `${street}|${line}|all`,
    `${street}|anybet|${omahaDefendSizeOf(potFrac)}`,
    `${street}|anybet|all`,
  ];
}

/** The served cell for this wager (the finest key the table serves), or null when none is measured. */
export function omahaDefendCell(
  street: 'turn' | 'river',
  line: OmahaDefendLine,
  potFrac: number,
  cells: Readonly<Record<string, CellRow>> = OMAHA_DEFEND_PRIOR_DATA.cells
): OmahaDefendCell | null {
  if (!Number.isFinite(potFrac)) return null;
  const keys = omahaDefendCellKeys(street, line, potFrac);
  for (let level = 0; level < keys.length; level++) {
    const c = cells[keys[level]!];
    if (!c || !(c.players >= OMAHA_DEFEND_MIN_PLAYERS) || !(c.shown >= OMAHA_DEFEND_MIN_SHOWN))
      continue;
    if (!(c.topWeight <= OMAHA_DEFEND_TOP_WEIGHT + 1e-9)) continue;
    if (!Number.isFinite(c.nonValue) || !Number.isFinite(c.se)) continue;
    return { key: keys[level]!, level, ...c };
  }
  return null;
}

export interface OmahaDefendRecordRead {
  /** his record cleared the bar and moved the price */
  read: boolean;
  /** his shown wagers of the street and kind, and his raw non-value rate among them (null with none) */
  shown: number;
  rate: number | null;
  /** his rate over people's, and its band (all 1 when not read) */
  ratio: number;
  lo: number;
  hi: number;
  /** how many standard errors his rate lies from people's (0 with no record or no reference) */
  z: number;
}
const NO_RECORD: OmahaDefendRecordRead = Object.freeze({
  read: false,
  shown: 0,
  rate: null,
  ratio: 1,
  lo: 1,
  hi: 1,
  z: 0,
});

/**
 * STEP 2. His lifetime shown record of this street and kind against people's each-player-once rate in the same unit
 * (a shown made hand below a straight is non-value there). Read only with OMAHA_DEFEND_RECORD_MIN_SHOWN shown wagers
 * AND a difference beyond OMAHA_DEFEND_BAND_SE standard errors (his binomial error at people's rate, plus the
 * reference's own error). Read: his RAW rate over people's (no shrinkage), with his own sampling band. Else: nothing.
 */
export function omahaDefendRecordRead(
  street: 'turn' | 'river',
  kind: OmahaDefendKind,
  record: { shown: number; strong: number } | null | undefined,
  refs: Readonly<Record<string, { nonValue: number; se: number }>> = OMAHA_DEFEND_PRIOR_DATA.record
): OmahaDefendRecordRead {
  const ref = refs[`${street}|${kind}`];
  const n = record && Number.isFinite(record.shown) ? Math.floor(record.shown) : 0;
  if (!ref || !(ref.nonValue > 0) || !(ref.nonValue < 1) || !(n > 0)) return NO_RECORD;
  const strong = Math.max(0, Math.min(n, Number.isFinite(record!.strong) ? record!.strong : 0));
  const rate = (n - strong) / n;
  const p = ref.nonValue;
  const z = (rate - p) / Math.sqrt((p * (1 - p)) / n + ref.se * ref.se);
  if (n < OMAHA_DEFEND_RECORD_MIN_SHOWN || !(Math.abs(z) > OMAHA_DEFEND_BAND_SE))
    return { read: false, shown: n, rate, ratio: 1, lo: 1, hi: 1, z };
  // his own sampling error (the rate kept off 0 and 1 by half a wager so the band never collapses)
  const r = Math.min(1 - 0.5 / n, Math.max(0.5 / n, rate));
  const se = Math.sqrt((r * (1 - r)) / n);
  return {
    read: true,
    shown: n,
    rate,
    ratio: rate / p,
    lo: Math.max(0, rate - OMAHA_DEFEND_BAND_SE * se) / p,
    hi: Math.min(1, rate + OMAHA_DEFEND_BAND_SE * se) / p,
    z,
  };
}

export interface OmahaDefendEstimate {
  cell: OmahaDefendCell;
  record: OmahaDefendRecordRead;
  /** the non-value share priced: its mean and the two edges of its band */
  mean: number;
  lo: number;
  hi: number;
}
const clampShare = (q: number): number => Math.max(0, Math.min(OMAHA_DEFEND_MAX_SHARE, q));

/** STEPS 1 + 2: the non-value share of this wager and its band (the cell's, or his record's once it is read). */
export function omahaDefendEstimate(
  cell: OmahaDefendCell,
  record: OmahaDefendRecordRead
): OmahaDefendEstimate {
  if (record.read)
    return {
      cell,
      record,
      mean: clampShare(cell.nonValue * record.ratio),
      lo: clampShare(cell.nonValue * record.lo),
      hi: clampShare(cell.nonValue * record.hi),
    };
  return {
    cell,
    record,
    mean: clampShare(cell.nonValue),
    lo: clampShare(cell.nonValue - OMAHA_DEFEND_BAND_SE * cell.se),
    hi: clampShare(cell.nonValue + OMAHA_DEFEND_BAND_SE * cell.se),
  };
}

/**
 * The verdict's read for a non-value share: on the turn the share itself; on the river the three regions (the
 * cell's middle : bottom split kept), the weakest pool's share as the priced share.
 */
export function omahaDefendReadOf(
  street: 'turn' | 'river',
  cell: OmahaDefendCell,
  nonValue: number
): OmahaFacingBetEvRead {
  const q = clampShare(nonValue);
  if (street === 'turn' || cell.middle === undefined || cell.bottom === undefined)
    return { ...OMAHA_EV_UNKNOWN_READ, pricedShare: q, pricedRegions: null };
  const split = cell.middle + cell.bottom;
  const mid = split > 0 ? cell.middle / split : 0;
  return {
    ...OMAHA_EV_UNKNOWN_READ,
    pricedShare: q * (1 - mid),
    pricedRegions: { core: 1 - q, middle: q * mid, bottom: q * (1 - mid) },
  };
}

/**
 * THE PRICE-INDIFFERENCE FREQUENCY: the share of the Horse's range that must continue so that a pure bluff by the
 * bettor shows no profit. He risks his wager to win what was in the pot before it: a bet B into P risks B to win P
 * (continue 1 - B / (P + B)); a raise to R over the Horse's bet b into P risks R to win P + b (continue
 * 1 - R / (P + b + R)). In the call's own numbers: risk = the call + what the Horse already put in this street,
 * and risk + reward = what the call can win.
 */
export function omahaDefendFrequency(
  paid: number,
  winnable: number,
  heroStreetBet: number
): number | null {
  if (!(paid > 0) || !(winnable > 0)) return null;
  const risk = paid + Math.max(0, Number.isFinite(heroStreetBet) ? heroStreetBet : 0);
  if (!(risk < winnable)) return 0;
  return Math.max(0, Math.min(1, 1 - risk / winnable));
}

/** The measured range row of a node: the quantiles 0..100 of the Horses' hand strength there, or null (the river
 *  facing a raise has too few measured nodes: a straddle there is left to the standing verdict). */
export function omahaDefendRangeRow(
  game: string,
  street: 'turn' | 'river',
  kind: OmahaDefendKind,
  rows: Readonly<Record<string, readonly number[]>> = OMAHA_DEFEND_PRIOR_DATA.range
): readonly number[] | null {
  // the game's own row; the two games pooled where the game's row is refused (thinner than 200 nodes)
  for (const g of [String(game).toLowerCase(), 'any']) {
    const row = rows[`${g}|${street}|${kind}`];
    if (Array.isArray(row) && row.length === 101) return row;
  }
  return null;
}

/**
 * THE HAND'S RANK WITHIN THE HORSE'S OWN RANGE at the node: the share of the range that is STRONGER than this hand
 * (0 = the top of the range). Strength = the hand's equity against every holding with its own cards removed.
 * Deterministic: a pure function of the strength and the measured row. Null with no row.
 */
export function omahaDefendRangeRank(
  strength: number,
  row: readonly number[] | null
): number | null {
  if (!row || !Number.isFinite(strength)) return null;
  // the share of the range at or below this strength, by linear interpolation between the quantiles
  if (strength <= row[0]!) return 1;
  if (strength >= row[100]!) return 0;
  let lo = 0;
  let hi = 100;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (row[mid]! <= strength) lo = mid;
    else hi = mid;
  }
  const span = row[hi]! - row[lo]!;
  const below = (lo + (span > 0 ? (strength - row[lo]!) / span : 0)) / 100;
  return Math.max(0, Math.min(1, 1 - below));
}

export type OmahaDefendHow = 'band_call' | 'band_fold' | 'indifference_call' | 'indifference_fold';
export interface OmahaDefendDecision {
  call: boolean;
  how: OmahaDefendHow;
}

/**
 * STEP 3. Both edges of the band call: call. Both fold: fold. The band straddles break-even: the hands of the range
 * from the top down continue until the price-indifference frequency is defended, so this hand calls exactly when the
 * share of the range stronger than it is below that frequency. Null when the straddle cannot be ranked (no range row
 * or no frequency): the caller's own verdict then stands.
 */
export function omahaDefendDecide(
  callAtLo: boolean,
  callAtHi: boolean,
  rank: number | null,
  frequency: number | null
): OmahaDefendDecision | null {
  if (callAtLo && callAtHi) return { call: true, how: 'band_call' };
  if (!callAtLo && !callAtHi) return { call: false, how: 'band_fold' };
  if (rank === null || frequency === null) return null;
  return rank < frequency
    ? { call: true, how: 'indifference_call' }
    : { call: false, how: 'indifference_fold' };
}
