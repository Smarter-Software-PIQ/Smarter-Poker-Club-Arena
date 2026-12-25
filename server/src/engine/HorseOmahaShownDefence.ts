/**
 * THE SHOWN-STRENGTH FACING-BET DEFENCE (omahaFacingBetDefenceIsShownStrengthPriced; PLO lead-17 worker defend-v2,
 * 2026-12-10). Pure arithmetic: no telemetry, no opponent memory of its own (the caller passes the bettor's lifetime
 * counts), no draw and no clock. PLO4/PLO5 cash, turn and river, heads-up, facing a bet or raise. Default OFF. The
 * cells are measured on PEOPLE's shown wagers; the rule itself never asks whether the bettor is a person or a Horse
 * (owner rule 8, law anOmahaRuleNeverKeysOnPersonVsHorse): every bettor is priced alike.
 *
 * WHY (the successor of omahaFacingBetIsDefendedAtIndifference, graded once 2026-12-10, Evidence NOT MET; its code and
 * its record stay as they are). Three causes were verified on that grade's own outputs (lane folder defend-v2):
 *  1. THE RANK. It ranked the Horse's hand against the distribution of ALL Horse hands at the node type, while the
 *     hands whose price straddles are already a selected part: 695 of 842 straddles called (0.83; 363 of 378 on the
 *     river) where the price-indifference frequency averaged 0.56.
 *  2. THE UNIT. A cell held ONE number, the share of shown wagers outside a stated value region, and the verdict
 *     spread that share evenly over every weaker holding and the rest evenly over the value region. People's shown
 *     raises are not spread evenly: they sit at the top of the value region and just below it, so a hand that beats
 *     "the bottom of the value region" was credited with wins it does not have.
 *  3. THE LINE. The river calls it added after the bettor had check-raised an earlier street were river BETS priced
 *     on the pooled first-bet / fires-again cells: that line had no cell of its own.
 *
 * THE DESIGN.
 *  1. THE CELL is the STRENGTH HISTOGRAM of people's shown wagers of this street, line and size: strength = the
 *     share of holdings that beat the shown hand on that street's board (0 = the nuts), in the bins of
 *     HorseOmahaMeasuredBettorRange, EACH PLAYER COUNTED ONCE (nobody above OMAHA_SHOWN_DEFENCE_TOP_WEIGHT of a
 *     cell; his own raw histogram, no shrinkage), with the delete-one-player jackknife COVARIANCE of the histogram.
 *     Lines: first bet / fires again / a bet after his own earlier check-raise in the hand / raise / check-raise. A
 *     refused cell's parent answers (size pooled, then the line pooled within bets or within raises); a raise never
 *     reads a bet cell, and a bet after his earlier check-raise reads only the cell of its own size, with no parent
 *     at all: where that is refused the rule does not price the node (the standing verdict stands).
 *  2. THE PRICE is the Horse's exact share against each strength bin times the histogram. River: the bettor's
 *     strength is his percentile among holdings, so he beats the Horse exactly when his percentile is above the
 *     Horse's own (omahaShownDefenceRiverBins: no value region is assumed, and a block of tied holdings is what it
 *     is). Turn: the engine's exact per-bin counts over every river card (omahaPricedBinShares), a bin no holding
 *     falls in priced as the next STRONGER bin that holds holdings. Realization, rake and margin are the standing
 *     verdict's own.
 *  3. THE BAND is the uncertainty of THIS hand's expected value against THIS bettor (the EV is linear in the
 *     histogram: g' C g): the error of people's mean histogram (the cell's jackknife covariance) PLUS the spread of
 *     the players' own histograms between players, their sampling noise removed (the bettor in the hand is one
 *     player, not the mean of people: the first build's band held only the error of the mean, so it was sure about
 *     a bettor it knew nothing about), OMAHA_SHOWN_DEFENCE_BAND_SE each side. The spread enters on plain bets only
 *     (omahaShownDefenceSpreadOn): a raise line is never priced looser than what people showed. The bettor's own
 *     lifetime shown record moves the histogram's weak part (the part shown with less than a straight, the record's
 *     own unit) only from OMAHA_SHOWN_DEFENCE_RECORD_MIN_SHOWN shown wagers and beyond the same number of standard
 *     errors (HorseOmahaDefendPrior.omahaDefendRecordRead); then his own sampling error is the band: a bettor is
 *     exploited only on his own record.
 *  4. THE DECISION. The whole band calls: call. The whole band folds: fold. The band straddles the price: the hand's
 *     POSITION in the band (0 = it calls already at the band's low edge: it needs the least from the bettor) is
 *     ranked within the hands that actually reach such a node AND straddle (the measured distribution of that
 *     position per street and kind of wager, replayed on real Horse decisions), and the hand continues exactly when
 *     its rank is inside the price-indifference frequency (1 - risk / (risk + reward) of his wager). The realised
 *     defended share of straddles is then that frequency by construction. No random number is drawn.
 *
 * Identity never enters: the same arithmetic for every bettor.
 */
import { OMAHA_SHOWN_DEFENCE_DATA } from './HorseOmahaShownDefence.data.js';
import { omahaDefendSizeOf, type OmahaDefendRecordRead } from './HorseOmahaDefendPrior.js';
import { OMAHA_MEASURED_BIN_EDGES, OMAHA_MEASURED_BINS } from './HorseOmahaMeasuredBettorRange.js';

/** No player may weigh more than this share of a cell. */
export const OMAHA_SHOWN_DEFENCE_TOP_WEIGHT = 0.3;
/** A cell is served only with at least this many players and this many shown wagers. */
export const OMAHA_SHOWN_DEFENCE_MIN_PLAYERS = 5;
export const OMAHA_SHOWN_DEFENCE_MIN_SHOWN = 20;
/** The band: this many standard errors each side; also the bar his own record must clear. */
export const OMAHA_SHOWN_DEFENCE_BAND_SE = 2;
/** His lifetime shown record is read only from this many shown wagers of the street and kind. */
export const OMAHA_SHOWN_DEFENCE_RECORD_MIN_SHOWN = 30;
/** The weak part of a histogram moved by his record stays inside [0, this]. */
export const OMAHA_SHOWN_DEFENCE_MAX_WEAK = 0.95;
/** A straddle row is served only when measured on at least this many straddling decisions. */
export const OMAHA_SHOWN_DEFENCE_ROW_MIN = 60;
/** Quantile points of a straddle row (0..this). */
export const OMAHA_SHOWN_DEFENCE_ROW_STEPS = 20;

export type OmahaShownDefenceLine = 'first' | 'again' | 'crbet' | 'raise' | 'checkraise';
export type OmahaShownDefenceKind = 'bet' | 'raise';
export const omahaShownDefenceKindOf = (line: OmahaShownDefenceLine): OmahaShownDefenceKind =>
  line === 'raise' || line === 'checkraise' ? 'raise' : 'bet';
/**
 * Whether the band of a line carries the spread BETWEEN players. Only a plain bet (first bet, fires again): there
 * players are measured to differ in what they show (read-v3 2026-12-09: a player's own earlier shown record predicts
 * his later one, r +0.55 over 25 players). A raise, a check-raise and a bet after his own earlier check-raise do
 * not: no difference between players was measured on raise lines (r +0.01 over 23 players), their cells hold under
 * five shown wagers a player, so a spread there would be sampling noise read as doubt, and doubt widens the calls.
 * Those lines are never priced looser than what people showed: the error of people's mean alone.
 */
export const omahaShownDefenceSpreadOn = (line: OmahaShownDefenceLine): boolean =>
  line === 'first' || line === 'again';

const WAGERS = new Set(['bet', 'raise', 'all_in']);

/**
 * The bettor's line from the public action log. A raise after he checked this street is a check-raise, any other
 * raise a raise. A bet after he check-raised an EARLIER postflop street of this hand is 'crbet'; else a bet after he
 * bet or raised the street before fires again; otherwise the first bet.
 */
export function omahaShownDefenceLineOf(
  history:
    | ReadonlyArray<{ stage?: unknown; seat?: number; action?: string; amount?: number }>
    | null
    | undefined,
  street: 'turn' | 'river',
  seat: number,
  isRaise: boolean
): OmahaShownDefenceLine {
  const prev = street === 'river' ? 'turn' : 'flop';
  let checkedHere = false;
  let wageredBefore = false;
  let checkRaisedBefore = false;
  let stage = '';
  let checkedStage = false;
  let wagerOnStage = false;
  for (const a of history ?? []) {
    if (!a) continue;
    const s = String(a.stage);
    if (s !== stage) {
      stage = s;
      checkedStage = false;
      wagerOnStage = false;
    }
    const wager = WAGERS.has(String(a.action)) && Number(a.amount) > 0;
    if (a.seat === seat) {
      if (s === street && a.action === 'check') checkedHere = true;
      if (s === prev && wager) wageredBefore = true;
      if (a.action === 'check') checkedStage = true;
      // he checked this stage, another player wagered, and he wagered over it: a check-raise
      if ((s === 'flop' || s === 'turn') && s !== street && wager && checkedStage && wagerOnStage)
        checkRaisedBefore = true;
    } else if (wager) wagerOnStage = true;
  }
  if (isRaise) return checkedHere ? 'checkraise' : 'raise';
  if (checkRaisedBefore) return 'crbet';
  return wageredBefore ? 'again' : 'first';
}

/** The keys a wager reads, finest first. A raise never reads a bet cell; a bet after his earlier check-raise reads
 *  only the cell of its own size. */
export function omahaShownDefenceCellKeys(
  street: 'turn' | 'river',
  line: OmahaShownDefenceLine,
  potFrac: number
): string[] {
  if (omahaShownDefenceKindOf(line) === 'raise')
    return [`${street}|${line}|hu`, `${street}|anyraise|hu`, `${street}|anyraise|all`];
  const size = omahaDefendSizeOf(potFrac);
  if (line === 'crbet') return [`${street}|crbet|${size}`];
  return [
    `${street}|${line}|${size}`,
    `${street}|${line}|all`,
    `${street}|anybet|${size}`,
    `${street}|anybet|all`,
  ];
}

type CellRow = {
  players: number;
  shown: number;
  topWeight: number;
  hist: readonly number[];
  weak: readonly number[];
  cov: readonly number[];
  /** the covariance of the players' own histograms BETWEEN players (sampling noise removed), upper triangle */
  spread: readonly number[];
};
export interface OmahaShownDefenceCell extends CellRow {
  key: string;
  /** how many parents were climbed (0: the cell itself) */
  level: number;
}
const COV_LEN = (OMAHA_MEASURED_BINS * (OMAHA_MEASURED_BINS + 1)) / 2;

/** The served cell for this wager (the finest key the table serves), or null when none is measured. */
export function omahaShownDefenceCell(
  street: 'turn' | 'river',
  line: OmahaShownDefenceLine,
  potFrac: number,
  cells: Readonly<Record<string, CellRow>> = OMAHA_SHOWN_DEFENCE_DATA.cells
): OmahaShownDefenceCell | null {
  if (!Number.isFinite(potFrac)) return null;
  const keys = omahaShownDefenceCellKeys(street, line, potFrac);
  for (let level = 0; level < keys.length; level++) {
    const c = cells[keys[level]!];
    if (!c) continue;
    if (
      !(c.players >= OMAHA_SHOWN_DEFENCE_MIN_PLAYERS) ||
      !(c.shown >= OMAHA_SHOWN_DEFENCE_MIN_SHOWN)
    )
      continue;
    if (!(c.topWeight <= OMAHA_SHOWN_DEFENCE_TOP_WEIGHT + 1e-9)) continue;
    if (c.hist?.length !== OMAHA_MEASURED_BINS || c.weak?.length !== OMAHA_MEASURED_BINS) continue;
    if (c.cov?.length !== COV_LEN || c.spread?.length !== COV_LEN) continue;
    let sum = 0;
    let bad = false;
    for (let b = 0; b < OMAHA_MEASURED_BINS; b++) {
      const h = c.hist[b]!;
      const w = c.weak[b]!;
      if (!(h >= 0) || !(w >= 0) || w > h + 1e-6) bad = true;
      sum += h;
    }
    if (bad || Math.abs(sum - 1) > 1e-3) continue;
    return { ...c, key: keys[level]!, level };
  }
  return null;
}

export interface OmahaShownDefenceBins {
  /** the Horse's win and tie share against a bettor whose strength falls in each bin */
  win: number[];
  tie: number[];
}

/**
 * RIVER. The bettor's strength is his percentile among holdings (the share that beat him), spread evenly inside a
 * bin. The Horse is beaten by the strongest `beat` of holdings and tied with the next `tie`: against a bin [a, b) it
 * loses the part below `beat`, ties the part inside [beat, beat + tie) and wins the rest. Exact for the river: no
 * value region is assumed and a block of tied holdings is priced as the block it is.
 */
export function omahaShownDefenceRiverBins(
  beat: number,
  tie: number
): OmahaShownDefenceBins | null {
  if (!Number.isFinite(beat) || !Number.isFinite(tie)) return null;
  const lo = Math.max(0, Math.min(1, beat));
  const hi = Math.max(lo, Math.min(1, beat + Math.max(0, tie)));
  const win: number[] = [];
  const ties: number[] = [];
  for (let b = 0; b < OMAHA_MEASURED_BINS; b++) {
    const a = OMAHA_MEASURED_BIN_EDGES[b]!;
    const z = OMAHA_MEASURED_BIN_EDGES[b + 1]!;
    const w = z - a;
    const lose = Math.max(0, Math.min(z, lo) - a) / w;
    const tied = Math.max(0, Math.min(z, hi) - Math.max(a, lo)) / w;
    ties.push(tied);
    win.push(Math.max(0, 1 - lose - tied));
  }
  return { win, tie: ties };
}

/**
 * TURN. The engine's exact per-bin counts over every river card (omahaPricedBinShares). A bin no holding falls in
 * on this board is priced as the next STRONGER bin that holds holdings (a bettor of that strength holds, on this
 * board, a hand of the block above it): never the weaker side.
 */
export function omahaShownDefenceTurnBins(
  shares: { win: readonly number[]; tie: readonly number[]; mass: readonly number[] } | null
): OmahaShownDefenceBins | null {
  if (!shares || shares.win.length !== OMAHA_MEASURED_BINS) return null;
  const win: number[] = [];
  const tie: number[] = [];
  let last = -1;
  for (let b = 0; b < OMAHA_MEASURED_BINS; b++) {
    if (shares.mass[b]! > 1e-12) last = b;
    // no stronger bin holds a holding (cannot happen: the nuts sit in the first bin): the bin's own numbers
    const from = last >= 0 ? last : b;
    win.push(shares.win[from]!);
    tie.push(shares.tie[from]!);
  }
  return { win, tie };
}

export interface OmahaShownDefencePrice {
  /** chips the call puts in, and the chips it can win after rake */
  paid: number;
  win: number;
  /** the standing verdict's realization and margin */
  realization: number;
  margin: number;
}
export interface OmahaShownDefenceEstimate {
  /** the expected value of the call at the estimate and at the two edges of its band */
  ev: number;
  evLo: number;
  evHi: number;
  pWin: number;
  pTie: number;
  /** the standard deviation of the EV for one bettor drawn from people: the error of people's mean and the spread
   *  between players together (0 when his record set the band) */
  se: number;
}

/** The EV's coefficient on each bin's mass: EV = sum(h[b] * g[b]) - paid. */
function gain(bins: OmahaShownDefenceBins, p: OmahaShownDefencePrice): number[] {
  const g: number[] = [];
  for (let b = 0; b < OMAHA_MEASURED_BINS; b++)
    g.push(
      p.realization *
        (bins.win[b]! * (p.win + p.paid) + bins.tie[b]! * ((p.win - p.paid) / 2 + p.paid))
    );
  return g;
}

/**
 * STEPS 2 + 3: the EV of the call against the cell's histogram and its band. With his record read, the histogram's
 * weak part is his own (the cell's weak share times his rate over people's) and the band is his sampling band;
 * otherwise the band is the jackknife error of this hand's EV over the cell's players. Null when the price is not a
 * price.
 */
export function omahaShownDefenceEstimate(
  cell: OmahaShownDefenceCell,
  bins: OmahaShownDefenceBins,
  price: OmahaShownDefencePrice,
  record: OmahaDefendRecordRead | null,
  spreadBetweenPlayers: boolean
): OmahaShownDefenceEstimate | null {
  if (!(price.paid > 0) || !(price.win > 0)) return null;
  if (!Number.isFinite(price.realization) || !Number.isFinite(price.margin)) return null;
  const g = gain(bins, price);
  const R = price.realization;
  const at = (h: readonly number[]): { ev: number; pWin: number; pTie: number } => {
    let ev = -price.paid;
    let pWin = 0;
    let pTie = 0;
    for (let b = 0; b < OMAHA_MEASURED_BINS; b++) {
      ev += h[b]! * g[b]!;
      pWin += h[b]! * bins.win[b]! * R;
      pTie += h[b]! * bins.tie[b]! * R;
    }
    return { ev, pWin, pTie };
  };
  let q = 0;
  for (let b = 0; b < OMAHA_MEASURED_BINS; b++) q += cell.weak[b]!;
  if (record?.read && q > 1e-9 && q < 1 - 1e-9) {
    // his own weak share in the record's unit: the cell's weak part scaled, its strong part renormalised
    const moved = (ratio: number): number[] => {
      const q2 = Math.max(0, Math.min(OMAHA_SHOWN_DEFENCE_MAX_WEAK, q * ratio));
      return cell.hist.map(
        (h, b) => (cell.weak[b]! * q2) / q + ((h - cell.weak[b]!) * (1 - q2)) / (1 - q)
      );
    };
    const mean = at(moved(record.ratio));
    const a = at(moved(record.lo)).ev;
    const z = at(moved(record.hi)).ev;
    return { ...mean, evLo: Math.min(a, z), evHi: Math.max(a, z), se: 0 };
  }
  const mean = at(cell.hist);
  // the error of people's mean histogram, plus how far ONE bettor's own histogram lies from that mean: the price is
  // paid against the bettor in the hand, not against the average of people
  let v = 0;
  let between = 0;
  let k = 0;
  for (let i = 0; i < OMAHA_MEASURED_BINS; i++)
    for (let j = i; j < OMAHA_MEASURED_BINS; j++) {
      const c = (i === j ? 1 : 2) * g[i]! * g[j]!;
      v += c * cell.cov[k]!;
      between += c * cell.spread[k]!;
      k++;
    }
  const se = Math.sqrt(Math.max(0, v) + (spreadBetweenPlayers ? Math.max(0, between) : 0));
  return {
    ...mean,
    evLo: mean.ev - OMAHA_SHOWN_DEFENCE_BAND_SE * se,
    evHi: mean.ev + OMAHA_SHOWN_DEFENCE_BAND_SE * se,
    se,
  };
}

/** The measured straddle row of a street and kind (the kind's own, then the street's, then every straddle), or null:
 *  the position itself is then the rank. */
export function omahaShownDefenceStraddleRow(
  street: 'turn' | 'river',
  kind: OmahaShownDefenceKind,
  data: {
    rows: Readonly<Record<string, readonly number[]>>;
    n: Readonly<Record<string, number>>;
  } = OMAHA_SHOWN_DEFENCE_DATA.straddle
): readonly number[] | null {
  for (const key of [`${street}|${kind}`, `${street}|any`, 'any']) {
    const row = data.rows[key];
    if (
      Array.isArray(row) &&
      row.length === OMAHA_SHOWN_DEFENCE_ROW_STEPS + 1 &&
      (data.n[key] ?? 0) >= OMAHA_SHOWN_DEFENCE_ROW_MIN
    )
      return row;
  }
  return null;
}

/**
 * THE RANK of a straddling hand among the hands that reach such a node and straddle: the share of them whose
 * position in the band is BELOW this hand's (0 = the top: the hand that needs least from the bettor). Linear between
 * the row's quantiles; with no row the position itself. Deterministic.
 */
export function omahaShownDefenceRank(position: number, row: readonly number[] | null): number {
  const t = Math.max(0, Math.min(1, position));
  if (!row) return t;
  const n = row.length - 1;
  if (t <= row[0]!) return 0;
  if (t >= row[n]!) return 1;
  let lo = 0;
  let hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (row[mid]! <= t) lo = mid;
    else hi = mid;
  }
  const span = row[hi]! - row[lo]!;
  return Math.max(0, Math.min(1, (lo + (span > 0 ? (t - row[lo]!) / span : 0)) / n));
}

export type OmahaShownDefenceHow =
  | 'band_call'
  | 'band_fold'
  | 'indifference_call'
  | 'indifference_fold';
export interface OmahaShownDefenceDecision {
  call: boolean;
  how: OmahaShownDefenceHow;
  /** a straddle: the hand's position in the band and its rank among straddling hands */
  position: number | null;
  rank: number | null;
}

/**
 * STEP 4. The whole band above the margin: call. The whole band at or below it: fold. A straddle continues exactly
 * when its rank among straddling hands is inside the price-indifference frequency. Null with no frequency: the
 * caller's own verdict then stands.
 */
export function omahaShownDefenceDecide(
  est: OmahaShownDefenceEstimate,
  margin: number,
  row: readonly number[] | null,
  frequency: number | null
): OmahaShownDefenceDecision | null {
  if (est.evLo > margin) return { call: true, how: 'band_call', position: null, rank: null };
  if (!(est.evHi > margin)) return { call: false, how: 'band_fold', position: null, rank: null };
  if (frequency === null || !Number.isFinite(frequency)) return null;
  const span = est.evHi - est.evLo;
  const position = span > 0 ? Math.max(0, Math.min(1, (margin - est.evLo) / span)) : 0.5;
  const rank = omahaShownDefenceRank(position, row);
  return rank < frequency
    ? { call: true, how: 'indifference_call', position, rank }
    : { call: false, how: 'indifference_fold', position, rank };
}

/** Test and benchmark seam: a sink for each priced decision's numbers (the lane's straddle measurement). No rule
 *  reads it; null (the default) = nothing is recorded. */
let traceSink: ((row: Record<string, unknown>) => void) | null = null;
export function omahaShownDefenceTraceTo(
  fn: ((row: Record<string, unknown>) => void) | null
): void {
  traceSink = fn;
}
export function omahaShownDefenceTrace(row: () => Record<string, unknown>): void {
  if (traceSink) traceSink(row());
}
