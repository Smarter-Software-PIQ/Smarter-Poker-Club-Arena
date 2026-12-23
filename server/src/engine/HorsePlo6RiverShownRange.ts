/**
 * PLO6 RIVER FACING A BET IS PRICED ON WHAT PLO6 BETTORS SHOW (option `plo6RiverFacingBetIsPricedOnShownHands`,
 * default OFF, read `=== true`; PLO lead-24 worker plo6river24, 2026-12-20).
 *
 * Owner orders (standing): PLO6 is audited and improved fully; a Horse decides from the math (price, cards, measured
 * data on the bettor), never from a blanket rule; "in PLO6 if it's not the nuts it's probably not good" describes the
 * game, it is not a licence for a fixed fold; who a player is (person or Horse) never selects a strategy.
 *
 * THE DEFECT (docs/horse-root-causes.d/plo6-river-facing-bet-family.md). PLO6 Horses answer a river bet with fixed rules
 * that ignore the price and the bettor: V58/V59 (fold when ONE RANDOM six-card hand beats the Horse 15% / 30% of the
 * time and the price is over 0.10) and the paired-board fold. Measured Dec 8: they fold 73-85% to river bets at every
 * size where break-even is 20-52%, and the calls they make win 17% (24% needed), usually second-best of the same kind.
 * Earlier priced builds failed for causes this module answers by construction:
 *  - a HAND-SET value-heavy range (plo6FacingBetIsLinePriced, plo6FacingBetIsPriced): here the range is measured;
 *  - a BORROWED cross-game range (plo6RiverFacingBetIsCompositionPriced fell back to PLO4 cells, whose bettors bet weak
 *    hands far more often: -29.8 +/- 2.1 bb/100 against a value-only bettor): here PLO6 is the only source, and a cell
 *    that does not qualify gives no change (law aPlo6RiverPricingReadsNoOtherGame);
 *  - one player supplying most of a cell: here every player is counted once and a cell with one player over 0.30 of its
 *    wagers or read hands, or under 20 players, is refused (the same law);
 *  - a decision made inside the estimate's own error: here none is (|equity - price| >= 2 x error).
 *
 * WHAT IT DOES. PLO6 cash (table), one board, no bomb pot, no All-In-Or-Fold, no hi-lo, pot-limit, the RIVER, the Horse
 * facing a wager: the first wager of the river (kind b) or a raise of the Horse's own river wager (kind r); at most
 * PLO6_SHOWN_MAX_OTHERS other live players.
 *  - The bettor's range: the measured strength histogram of PLO6 river wagers of his kind and size (line cell first,
 *    the size cell with the line merged when the line cell is refused), every bettor unlabelled, each player counted
 *    once (HorsePlo6RiverShownRangeTables.json, scripts/ops/plo6-river-shown-composition-fit.mjs).
 *  - Heads-up: the Horse's equity is exact (six-card card removal over the strength bins, omahaOpeningBinsOnBoard);
 *    error = the spread of that equity over the cell's per-player histograms / sqrt(players).
 *  - Multiway: a card-seeded sample of PLO6_SHOWN_SETS disjoint showdown sets; the bettor's holding from his cell, every
 *    other player from his own seeded stream (HorseOmahaFieldDraws): a player already in (he matched the wager, or is
 *    all in) from the same cell, a player still to act uniform over the unseen holdings (the board and the Horse's
 *    blockers alone: he continues exactly when he beats the Horse). Error = sqrt(sampling^2 + heads-up spread^2).
 *  - price = call / (pot + call) with the call capped at the Horse's stack. A fold becomes the call when
 *    equity - price >= 2 x error; a call becomes the fold when price - equity >= 2 x error. Inside the band, or with no
 *    usable cell, the decision given stands. A raise is never made or removed.
 * Node-pure: no Math.random, no memory, no identity, no unshown card; the same node gives the same verdict on any worker.
 */
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { createOmahaHiBoardScorer, omahaCardId, scoreOmahaHiPartial } from './HorseEval.js';
import {
  omahaOpeningBinsOnBoard,
  type OmahaOpeningBinClassifier,
} from './HorseOmahaRiverOpeningBet.js';
import { withSixCardCount } from './HorseOmahaFacingBetEv.js';
import {
  omahaFieldDraws,
  omahaFieldDrawStream,
  omahaFieldDrawSubSeed,
} from './HorseOmahaFieldDraws.js';
import { omahaIsTournamentMode } from './HorseOmahaTournamentScope.js';
import tables from './HorsePlo6RiverShownRangeTables.json' with { type: 'json' };

export interface Plo6ShownCell {
  wagers: number;
  read: number;
  players: number;
  top1: number;
  topRead: number;
  refused: boolean;
  hist: number[];
  hists: number[][];
}
const T = tables as unknown as {
  version: string;
  binEdges: number[];
  refuse: { top1: number; minPlayers: number };
  cells: Record<string, Plo6ShownCell>;
};
export const PLO6_SHOWN_RANGE_VERSION: string = T.version;
/** The one-player share above which a cell is refused, and the fewest players with a read hand. */
export const PLO6_SHOWN_TOP_SHARE_MAX = 0.3;
export const PLO6_SHOWN_MIN_PLAYERS = 20;
/** No decision inside this many standard errors of the price. */
export const PLO6_SHOWN_Z = 2;
/** Other live players priced (more: no change). */
export const PLO6_SHOWN_MAX_OTHERS = 4;
/** Multiway: pool of unseen holdings and disjoint showdown sets. */
export const PLO6_SHOWN_POOL = 3000;
export const PLO6_SHOWN_SETS = 1200;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const WAGER = new Set(['bet', 'raise', 'all_in']);
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;
const RANKS = '23456789TJQKA';
const key = (c: Card): string => `${String(c.rank)}${String(c.suit)}`;

export type Plo6ShownLine = 'agg' | 'vsAgg' | 'chk';
export interface Plo6ShownSpot {
  bettor: SeatPlayer;
  kind: 'b' | 'r';
  line: Plo6ShownLine;
  size: number;
  paid: number;
  price: number;
  allInCall: boolean;
  /** other live players already in (matched the wager or all in), and still to act, bettor excluded */
  inCount: number;
  behind: number;
}

/** The size cell of a wager of `x` x the pot before it. */
export function plo6ShownSizeCell(x: number): 's1' | 's2' | 's3' | 's4' {
  return x <= 0.35 ? 's1' : x <= 0.6 ? 's2' : x <= 0.85 ? 's3' : 's4';
}

/** The spot, or null: PLO6 cash river, the Horse facing a wager (first wager or a raise of its own). */
export function plo6ShownSpot(player: SeatPlayer, gs: HorseGameStateV2): Plo6ShownSpot | null {
  try {
    if (String(gs.gameVariant ?? '').toLowerCase() !== 'plo6') return null;
    if (String(gs.stage ?? '') !== 'river') return null;
    if (omahaIsTournamentMode(gs)) return null;
    if (
      gs.variantRules?.splitLow8OrBetter ||
      (gs.boardCount ?? 1) !== 1 ||
      gs.communityCards2?.length ||
      gs.communityCards3?.length ||
      gs.bombPot === true ||
      gs.allInOrFold ||
      gs.wagersCapped === true ||
      gs.bettingStructure === 'fixed_limit'
    )
      return null;
    if ((gs.communityCards ?? []).length !== 5) return null;
    if ((player.cards ?? []).length !== 6) return null;
    if (player.is_folded || player.is_all_in || !(player.stack > 0)) return null;
    const toCall = fin(gs.toCall)
      ? gs.toCall
      : Math.max(0, (gs.currentBet || 0) - (player.bet || 0));
    if (!(toCall > 0.005)) return null;
    if (!fin(gs.pot) || !(gs.pot > toCall)) return null;
    const history = Array.isArray(gs.actionHistory) ? gs.actionHistory : [];
    const river = history.filter((a) => String(a.stage) === 'river');
    const last = [...river].reverse().find((a) => WAGER.has(String(a.action)));
    if (!last) return null;
    const live = (gs.players ?? []).filter(
      (p) => p.seat !== player.seat && !p.is_folded && !p.is_sitting_out
    );
    const bettor = live.find((p) => p.seat === last.seat);
    if (!bettor) return null;
    const others = live.filter((p) => p.seat !== bettor.seat);
    if (others.length > PLO6_SHOWN_MAX_OTHERS) return null;
    const cb = gs.currentBet || 0;
    let inCount = 0;
    for (const p of others) if (p.is_all_in || (p.bet || 0) >= cb - 0.005) inCount++;
    const heroWagered = river.some((a) => a.seat === player.seat && WAGER.has(String(a.action)));
    const kind: 'b' | 'r' = heroWagered ? 'r' : 'b';
    // a re-raise by the Horse earlier on this river, or a wager by a third player, is outside the measured cells
    const wagerers = new Set(river.filter((a) => WAGER.has(String(a.action))).map((a) => a.seat));
    if (kind === 'b' && wagerers.size !== 1) return null;
    if (kind === 'r' && (wagerers.size !== 2 || !wagerers.has(player.seat))) return null;
    let turnLast: number | null = null;
    for (const a of history)
      if (String(a.stage) === 'turn' && WAGER.has(String(a.action))) turnLast = a.seat;
    const line: Plo6ShownLine =
      turnLast === null ? 'chk' : turnLast === bettor.seat ? 'agg' : 'vsAgg';
    const stack = Math.max(0, player.stack);
    const paid = Math.min(toCall, stack);
    const price = paid / (gs.pot + paid);
    if (!fin(price) || !(price > 0) || !(price < 1)) return null;
    return {
      bettor,
      kind,
      line,
      size: toCall / (gs.pot - toCall),
      paid,
      price,
      allInCall: toCall >= stack - 0.005,
      inCount,
      behind: others.length - inCount,
    };
  } catch {
    return null;
  }
}

/** True when the cell is PLO6-measured and passes the one-player and player-count rules. */
export function plo6ShownCellUsable(
  k: string,
  c: Plo6ShownCell | undefined | null
): c is Plo6ShownCell {
  return (
    k.startsWith('plo6|') &&
    !!c &&
    !c.refused &&
    c.top1 <= PLO6_SHOWN_TOP_SHARE_MAX + 1e-9 &&
    c.topRead <= PLO6_SHOWN_TOP_SHARE_MAX + 1e-9 &&
    c.players >= PLO6_SHOWN_MIN_PLAYERS &&
    Array.isArray(c.hists) &&
    c.hists.length >= PLO6_SHOWN_MIN_PLAYERS &&
    Array.isArray(c.hist) &&
    c.hist.length === T.binEdges.length - 1
  );
}

/** The usable cell for the spot: the line cell, else the size cell with the line merged; never another game. */
export function plo6ShownCell(
  kind: 'b' | 'r',
  line: Plo6ShownLine,
  size: number
): { key: string; cell: Plo6ShownCell } | null {
  const s = plo6ShownSizeCell(size);
  for (const k of [`plo6|${kind}|${line}|${s}`, `plo6|${kind}|all|${s}`]) {
    const c = T.cells[k];
    if (plo6ShownCellUsable(k, c)) return { key: k, cell: c };
  }
  return null;
}

interface Bins {
  mass0: number[];
  mass: number[];
  beat: number[];
  tie: number[];
}
/** The bin weights of a histogram after the Horse's card removal (sum 1), or null. */
function removalWeights(hist: readonly number[], bins: Bins): number[] | null {
  const nb = bins.mass0.length;
  if (hist.length !== nb) return null;
  const w0 = hist.map((h, b) => (bins.mass0[b] > 0 ? Math.max(0, h) : 0));
  const s0 = w0.reduce((a, b) => a + b, 0);
  if (!(s0 > 0)) return null;
  const w1 = w0.map((x, b) => (bins.mass0[b] > 0 ? ((x / s0) * bins.mass[b]) / bins.mass0[b] : 0));
  const s1 = w1.reduce((a, b) => a + b, 0);
  if (!(s1 > 0)) return null;
  return w1.map((x) => x / s1);
}
/** The Horse's exact heads-up equity against a strength histogram (card removal over the bins). */
export function plo6ShownEquity(hist: readonly number[], bins: Bins): number | null {
  const w = removalWeights(hist, bins);
  if (!w) return null;
  let eq = 0;
  for (let b = 0; b < w.length; b++) eq += w[b] * (bins.beat[b] + bins.tie[b] / 2);
  return eq;
}

function seedOf(hole: readonly Card[], board: readonly Card[], dead: readonly Card[]): number {
  const s = [...hole.map(key).sort(), '|', ...board.map(key), '|', ...dead.map(key).sort()].join(
    ','
  );
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0 || 1;
}

/**
 * The multiway equity sample: disjoint showdown sets, the bettor and players already in from the cell's histogram
 * (bin by the histogram after card removal, holding uniform in the bin), players still to act uniform. Pure on the
 * cards. Returns the equity and its sampling standard error, or null.
 */
export function plo6ShownMultiwayEquity(
  hole: Card[],
  board: Card[],
  dead: Card[],
  hist: readonly number[],
  inCount: number,
  behind: number
): { equity: number; se: number; sets: number } | null {
  const classify: OmahaOpeningBinClassifier = {};
  const bins = withSixCardCount(() => omahaOpeningBinsOnBoard(hole, board, dead, classify, true));
  if (!bins || !classify.binOfIds) return null;
  const w = removalWeights(hist, bins);
  if (!w) return null;
  const removed = new Set([...hole, ...board, ...dead].map(key));
  const unseen: Card[] = [];
  for (const s of SUITS)
    for (const r of RANKS) {
      const c = { rank: r, suit: s } as Card;
      if (!removed.has(key(c))) unseen.push(c);
    }
  const m = unseen.length;
  const n = 6;
  const others = inCount + behind;
  if (m < n * (others + 2)) return null;
  const ids = unseen.map(omahaCardId);
  const fast = createOmahaHiBoardScorer();
  fast.setBoard(board);
  const pair = new Float64Array(m * m);
  const two: Card[] = [unseen[0], unseen[0]];
  for (let i = 0; i < m; i++)
    for (let j = i + 1; j < m; j++) {
      two[0] = unseen[i];
      two[1] = unseen[j];
      const sc = fast.score(two);
      pair[i * m + j] = sc;
      pair[j * m + i] = sc;
    }
  const seed = seedOf(hole, board, dead);
  const rnd = omahaFieldDrawStream(omahaFieldDrawSubSeed(seed, 'plo6-shown-pool'));
  const P = PLO6_SHOWN_POOL;
  const cards = new Int8Array(P * n);
  const strength = new Float64Array(P);
  const binOf = new Int8Array(P);
  const deck = new Int8Array(m);
  const idBuf = new Int32Array(n);
  const nb = w.length;
  const byBin: number[][] = Array.from({ length: nb }, () => []);
  for (let p = 0; p < P; p++) {
    for (let i = 0; i < m; i++) deck[i] = i;
    for (let k = 0; k < n; k++) {
      const j = k + Math.floor(rnd() * (m - k));
      const t = deck[k];
      deck[k] = deck[j];
      deck[j] = t;
      cards[p * n + k] = deck[k];
      idBuf[k] = ids[deck[k]];
    }
    let best = 0;
    for (let a = 0; a < n; a++)
      for (let b = a + 1; b < n; b++) {
        const sc = pair[cards[p * n + a] * m + cards[p * n + b]];
        if (sc > best) best = sc;
      }
    strength[p] = best;
    const b = classify.binOfIds(idBuf, 0, n);
    binOf[p] = b;
    if (b >= 0 && b < nb) byBin[b].push(p);
  }
  const cum: number[] = [];
  let acc = 0;
  for (let b = 0; b < nb; b++) {
    acc += byBin[b].length > 0 ? w[b] : 0;
    cum.push(acc);
  }
  if (!(acc > 0)) return null;
  const hero = scoreOmahaHiPartial(hole, board);
  const used = new Uint8Array(m);
  const free = (p: number): boolean => {
    for (let k = 0; k < n; k++) if (used[cards[p * n + k]]) return false;
    return true;
  };
  const mark = (p: number, v: number): void => {
    for (let k = 0; k < n; k++) used[cards[p * n + k]] = v;
  };
  const fromCell = (u1: number, u2: number): number => {
    const x = u1 * acc;
    let b = 0;
    while (b < nb - 1 && x >= cum[b]) b++;
    const list = byBin[b];
    if (!list.length) return -1;
    const at = Math.floor(u2 * list.length);
    for (let t = 0; t < Math.min(list.length, 64); t++) {
      const p = list[(at + t) % list.length];
      if (free(p)) return p;
    }
    return -1;
  };
  const uniform = (u: number): number => {
    const at = Math.floor(u * P);
    for (let t = 0; t < 64; t++) {
      const p = (at + t) % P;
      if (free(p)) return p;
    }
    return -1;
  };
  const bettorStream = omahaFieldDrawStream(omahaFieldDrawSubSeed(seed, 'plo6-shown-bettor'));
  const field = omahaFieldDraws('plo6ShownRiver', seed, others, inCount);
  // two units per field player per set: each player's own stream, advanced the same way whatever the others drew
  const field2 = omahaFieldDraws('plo6ShownRiver', seed ^ 0x5bd1e995, others, inCount);
  const picked: number[] = [];
  let sum = 0;
  let sum2 = 0;
  let sets = 0;
  for (let s = 0; s < PLO6_SHOWN_SETS; s++) {
    const u1 = bettorStream();
    const u2 = bettorStream();
    field.next(u1, true);
    field2.next(u2, true);
    picked.length = 0;
    const pb = fromCell(u1, u2);
    if (pb < 0) continue;
    mark(pb, 1);
    picked.push(pb);
    let ok = true;
    for (let f = 0; f < others; f++) {
      const g = f < inCount ? fromCell(field.unit[f], field2.unit[f]) : uniform(field.unit[f]);
      if (g < 0) {
        ok = false;
        break;
      }
      mark(g, 1);
      picked.push(g);
    }
    for (const p of picked) mark(p, 0);
    if (!ok) continue;
    let best = 0;
    let ties = 0;
    for (const p of picked) {
      const x = strength[p];
      if (x > best) {
        best = x;
        ties = x === hero ? 1 : 0;
      } else if (x === best && x === hero) ties++;
    }
    const r = hero > best ? 1 : hero === best ? 1 / (1 + ties) : 0;
    sum += r;
    sum2 += r * r;
    sets++;
  }
  if (sets < PLO6_SHOWN_SETS / 2) return null;
  const equity = sum / sets;
  const v = Math.max(0, sum2 / sets - equity * equity);
  return { equity, se: Math.sqrt(v / sets), sets };
}

export interface Plo6ShownVerdict {
  equity: number;
  se: number;
  price: number;
  paid: number;
  allInCall: boolean;
  key: string;
  players: number;
  kind: 'b' | 'r';
  multiway: boolean;
  callPriced: boolean;
  foldPriced: boolean;
}

/** The verdict at this node, or null outside the scope or with no usable cell. Pure on the node. */
export function plo6ShownVerdict(
  player: SeatPlayer,
  gs: HorseGameStateV2
): Plo6ShownVerdict | null {
  try {
    const spot = plo6ShownSpot(player, gs);
    if (!spot) return null;
    const pick = plo6ShownCell(spot.kind, spot.line, spot.size);
    if (!pick) return null;
    const hole = player.cards as Card[];
    const board = gs.communityCards as Card[];
    const dead = (player.knownDeadCards ?? []) as Card[];
    const bins = withSixCardCount(() =>
      omahaOpeningBinsOnBoard(hole, board, dead, undefined, true)
    );
    if (!bins) return null;
    const hu = plo6ShownEquity(pick.cell.hist, bins);
    if (hu === null) return null;
    const per = pick.cell.hists
      .map((h) => plo6ShownEquity(h, bins))
      .filter((x): x is number => x !== null);
    if (per.length < PLO6_SHOWN_MIN_PLAYERS) return null;
    const mean = per.reduce((a, b) => a + b, 0) / per.length;
    const sd = Math.sqrt(per.reduce((a, x) => a + (x - mean) ** 2, 0) / (per.length - 1));
    const spread = sd / Math.sqrt(per.length);
    let equity = hu;
    let se = spread;
    const multiway = spot.inCount + spot.behind > 0;
    if (multiway) {
      const mw = plo6ShownMultiwayEquity(
        hole,
        board,
        dead,
        pick.cell.hist,
        spot.inCount,
        spot.behind
      );
      if (!mw) return null;
      equity = mw.equity;
      se = Math.sqrt(mw.se * mw.se + spread * spread);
    }
    const band = PLO6_SHOWN_Z * se;
    return {
      equity,
      se,
      price: spot.price,
      paid: spot.paid,
      allInCall: spot.allInCall,
      key: pick.key,
      players: per.length,
      kind: spot.kind,
      multiway,
      callPriced: equity - spot.price >= band && equity > spot.price,
      foldPriced: spot.price - equity >= band && spot.price > equity,
    };
  } catch {
    return null;
  }
}

/**
 * Receipt validator seam (request-pure): may the rule have turned `before` into `after` here? A call only for the
 * exact chips of the call.
 */
export function plo6ShownAdmits(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  before: string,
  after: string,
  amount: number | null | undefined
): boolean {
  const v = plo6ShownVerdict(player, gs);
  if (!v) return false;
  if (after === 'fold') return (before === 'call' || before === 'all_in') && v.foldPriced;
  if (after === 'call' && before === 'fold')
    return v.callPriced && fin(amount) && Math.abs(amount - v.paid) <= 0.011;
  if (after === 'all_in' && before === 'fold') return v.callPriced && v.allInCall;
  return false;
}
