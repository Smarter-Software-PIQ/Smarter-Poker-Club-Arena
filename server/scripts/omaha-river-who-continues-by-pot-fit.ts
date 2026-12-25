/**
 * THE FIT OF HorseOmahaRiverWhoContinuesByPotTables.json (PLO lead-26 worker riverbet31, 2026-12-25): what a heads-up
 * PLO4 cash river opening bet by a Horse really returned when it was answered, how often it was folded to, and what a
 * river check really returned, by the betting Horse's hand band (q, the exact share of holdings that beat it), the
 * bet's size class, position AND THE POT AT THE DECISION IN BIG BLINDS. Read by the default-off
 * omahaRiverOpeningBetIsPricedOnWhoContinuesByPot (HorseOmahaRiverWhoContinuesByPot.ts).
 *
 * Why its own fit: the first table (omaha-river-who-continues-fit.ts) holds three games and no pot size; its grade
 * failed on both (docs/horse-root-causes.d/the-river-who-continues-price-had-no-pot-size-and-one-table-for-three-
 * games.md). PLO5 and PLO6 hands are not read here at all.
 *
 * INPUT: pages of scripts/ops/horse-measured-table-pull.mjs --kind plo-river-openings (public actions, the chips each
 * seat put in and got back, the big blind, and a Horse's own dealt cards: scripts/ops/horse-audit-own-cards.mjs). A
 * Horse's own cards are used ONLY to place that Horse's own decision in a band (rule 3 of that module). No opponent
 * card is read, no person/Horse label of the opponent is read: every opponent counts the same.
 *
 *   npx tsx scripts/omaha-river-who-continues-by-pot-fit.ts --out <file> --version <v> --from <ISO> --to <ISO> <page.json>...
 *   (run from server/; or through scripts/ops/horse-measured-table-refit.mjs, fit id omaha-river-who-continues-by-pot)
 *   npx tsx scripts/omaha-river-who-continues-by-pot-fit.ts --read <page.json>...
 *   THE WEEKLY READ BY POT CLASS: what the river opening bets of the bands really returned against the stored table's
 *   check value, and the fold share against the stored cell's, in each pot class; exit 11 when a pot class's bets lose
 *   to the check by 2 standard errors or its fold share has left the stored one by 2 standard errors and 5 points
 *   (byPotOutcomeRead): the two things the first table could not see.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { Card } from '../src/types.js';
import { omahaRiverWhoContinuesQ } from '../src/engine/HorseOmahaRiverWhoContinues.js';
import { omahaRiverByPotCells } from '../src/engine/HorseOmahaRiverWhoContinuesByPot.js';
import {
  WHO_CONTINUES_BAND_EDGES,
  WHO_CONTINUES_K,
  WHO_CONTINUES_MIN_PARENT,
  WHO_CONTINUES_RECORD_BIG,
  WHO_CONTINUES_RECORD_K,
  WHO_CONTINUES_SIZE_EDGES,
  cardOf,
  type WhoContinuesRow,
} from './omaha-river-who-continues-fit.js';

export const BY_POT_GAME = 'plo4';
/** The pot at the decision in big blinds: under 15, 15 to under 30, 30 to under 60, 60 and more (declared in the
 *  option's bars before the fit: lane record riverbet31/BARS.md). */
export const BY_POT_EDGES_BB = [15, 30, 60];
/** Where each band is split in two: the stronger half is at or under its middle (the split the refutation of the first
 *  table's pooling was measured on: docs/horse-fitted-shades.json, openRefutations). */
export const BY_POT_BAND_MIDS = [0.2, 0.4, 0.6, 0.775];
/** Folded-to bets a pot cell needs before its own "part of the pot returned" replaces the parent's. */
export const BY_POT_MIN_FOLDED_TO = 20;
const WAGER = new Set(['bet', 'raise', 'all_in']);
const ANSWER = new Set(['fold', 'call', 'raise', 'all_in']);

export interface ByPotRow extends WhoContinuesRow {
  bb?: number | string | null;
}

export interface ByPotObservation {
  band: string;
  /** the half of the band: 'b1a' the stronger, 'b1b' the weaker ('x' outside the bands) */
  half: string;
  /** the betting Horse's seat holder, kept only to cluster the pooling tests (never written to the table) */
  who: string;
  /** hand played in the first or the second half of the pulled window (set by the fit's main; the pooling test) */
  late?: boolean;
  position: 'ip' | 'oop';
  pot: string;
  kind: 'bet' | 'check';
  size?: 's' | 'm' | 'l';
  ratio?: number;
  /** the pot at the decision in big blinds */
  potBb: number;
  big?: boolean;
  answered?: boolean;
  w?: number;
  fw?: number;
  v?: number;
  hand: string;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const bandOf = (q: number): string | null => {
  const e = WHO_CONTINUES_BAND_EDGES;
  for (let i = 0; i + 1 < e.length; i++) if (q > e[i] && q <= e[i + 1]) return `b${i + 1}`;
  return null;
};
const sizeOf = (ratio: number): 's' | 'm' | 'l' =>
  ratio <= WHO_CONTINUES_SIZE_EDGES[0] ? 's' : ratio <= WHO_CONTINUES_SIZE_EDGES[1] ? 'm' : 'l';
export const halfOf = (band: string, q: number): string => {
  const mid = BY_POT_BAND_MIDS[Number(band.slice(1)) - 1];
  return Number.isFinite(mid) ? `${band}${q <= mid ? 'a' : 'b'}` : 'x';
};
export const potClassOf = (potBb: number): string =>
  `p${BY_POT_EDGES_BB.reduce((i, e) => (potBb >= e ? i + 1 : i), 0)}`;

/** The river opening decisions of one PLO4 hand's Horses (each Horse's first river action with nothing to call). */
export function byPotObservationsOf(h: ByPotRow): ByPotObservation[] {
  const out: ByPotObservation[] = [];
  if (String(h.gv ?? '').toLowerCase() !== BY_POT_GAME) return out;
  const bb = Number(h.bb);
  if (!Number.isFinite(bb) || !(bb > 0)) return out;
  const board = (Array.isArray(h.board) ? h.board : []).map(cardOf);
  if (board.length !== 5 || board.some((c) => !c)) return out;
  const pre = new Set(h.pre ?? []);
  const live = (h.pl ?? []).filter(([seat]) => !pre.has(seat));
  if (live.length !== 2 || !Array.isArray(h.sn)) return out;
  const node = new Map(h.sn.map((r) => [r[0], r]));
  // nobody all-in before the river: both live seats hold chips at the first river node
  for (const [seat] of live) if (!((node.get(seat)?.[1] ?? 0) > 0)) return out;
  const acted = new Set<number>();
  let wagered = false;
  const ra = (h.ra ?? []).filter((a) => a[1] === 'check' || WAGER.has(a[1]) || ANSWER.has(a[1]));
  for (let i = 0; i < ra.length; i++) {
    const [seat, action, amount, pot, toCall] = ra[i];
    const first = !acted.has(seat);
    acted.add(seat);
    if (wagered) break;
    const me = live.find(([s]) => s === seat);
    const him = live.find(([s]) => s !== seat);
    if (WAGER.has(action)) wagered = true;
    if (!first || !me || !him) continue;
    if (action !== 'check' && action !== 'bet' && action !== 'all_in') continue;
    if (!(Number(toCall ?? 0) <= 0.005) || !(Number(pot) > 0)) continue;
    const cards = (h.own?.[me[1]] ?? []).map(cardOf);
    if (cards.length !== 4 || cards.some((c) => !c)) continue;
    const fx = h.fx?.[me[1]];
    const before = node.get(seat)?.[3];
    if (!fx || !Number.isFinite(Number(fx[0])) || !Number.isFinite(Number(before))) continue;
    const q = omahaRiverWhoContinuesQ(cards as Card[], board as Card[], []);
    if (q === null) continue;
    // outside every band ('x'): the bet still counts in the population fold cells, and nowhere else
    const band = bandOf(q) ?? 'x';
    if (band === 'x' && action === 'check') continue;
    const half = band === 'x' ? 'x' : halfOf(band, q);
    const who = me[1];
    const position: 'ip' | 'oop' = ra.slice(0, i).some((a) => a[0] === him[0] && a[1] === 'check')
      ? 'ip'
      : 'oop';
    const net = Number(fx[1] ?? 0) - (Number(fx[0]) - Number(before));
    const P = Number(pot);
    const potBb = P / bb;
    if (action === 'check') {
      out.push({
        band,
        half,
        who,
        position,
        pot: potClassOf(potBb),
        potBb,
        kind: 'check',
        v: clamp(net / P, -2, 3),
        hand: h.id,
      });
      continue;
    }
    const B = Math.min(Number(amount ?? 0), Number(node.get(him[0])?.[1] ?? 0));
    if (!(B > 0)) continue;
    const next = ra.slice(i + 1).find((a) => a[0] === him[0] && ANSWER.has(a[1]));
    if (!next) continue;
    const answered = next[1] !== 'fold';
    out.push({
      band,
      half,
      who,
      position,
      pot: potClassOf(potBb),
      potBb,
      kind: 'bet',
      size: sizeOf(B / P),
      ratio: B / P,
      big: B / P > WHO_CONTINUES_RECORD_BIG,
      answered,
      ...(answered ? { w: clamp((net + B) / (P + 2 * B), 0, 1) } : { fw: clamp(net / P, 0, 1) }),
      hand: h.id,
    });
  }
  return out;
}

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

export interface ByPotPoolGroup {
  name: string;
  n: number;
  players: number;
  mean: number;
  se: number;
}
export interface ByPotPool {
  what: string;
  unit: string;
  groups: ByPotPoolGroup[];
  pooled: boolean;
}

/** Mean and standard error of values clustered by the betting Horse. */
function clustered(rows: { x: number; who: string }[]): {
  n: number;
  players: number;
  mean: number;
  se: number;
} {
  const n = rows.length;
  if (n === 0) return { n: 0, players: 0, mean: 0, se: 0 };
  const mean = rows.reduce((a, r) => a + r.x, 0) / n;
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.who, (by.get(r.who) ?? 0) + (r.x - mean));
  const G = by.size;
  let ss = 0;
  for (const v of by.values()) ss += v * v;
  const se = G > 1 ? Math.sqrt((ss * G) / (G - 1)) / n : 0;
  return { n, players: G, mean: Math.round(mean * 1e6) / 1e6, se: Math.round(se * 1e6) / 1e6 };
}

/**
 * WHAT THE TABLE KEEPS APART AND WHAT IT POOLS, EACH WITH ITS TEST (aFittedShadeDeclaresWhatItPools.law.test.ts reads
 * `pools` of a measured table: classes kept apart must differ, pooled classes must not). Standard errors are clustered
 * by the betting Horse.
 *  1. the pot class, KEPT APART: the fold share of the bets in the bands by pot class;
 *  2. the two halves of a band, KEPT APART: an answered bet's share of the final pot minus the mean of its band and
 *     size (the first table's cell), by half: the pooling the first table was refuted on;
 *  3. the two halves of the pulled window, POOLED: the fold share minus the mean of the bet's own half, size and pot
 *     class, by the half of the window the hand was dealt in (the table is one picture of two weeks).
 */
export function byPotPools(obs: ByPotObservation[]): ByPotPool[] {
  const bets = obs.filter((o) => o.kind === 'bet' && o.band !== 'x');
  const group = (name: string, rows: { x: number; who: string }[]): ByPotPoolGroup => ({
    name,
    ...clustered(rows),
  });
  const mean = (rows: ByPotObservation[], f: (o: ByPotObservation) => number) => {
    const by = new Map<string, { s: number; n: number }>();
    return {
      add(key: string, o: ByPotObservation) {
        const c = by.get(key) ?? { s: 0, n: 0 };
        c.s += f(o);
        c.n += 1;
        by.set(key, c);
      },
      of: (key: string) => {
        const c = by.get(key);
        return c && c.n > 0 ? c.s / c.n : 0;
      },
      rows,
    };
  };
  const fold = (o: ByPotObservation) => (o.answered ? 0 : 1);
  const potNames: Record<string, string> = {
    p0: 'under 15 bb',
    p1: '15 to under 30 bb',
    p2: '30 to under 60 bb',
    p3: '60 bb and more',
  };
  const byPot: ByPotPool = {
    what: 'the pot at the decision in big blinds (the pot class)',
    unit: 'share of river opening bets by hands in the bands that were folded to, clustered by the betting Horse',
    groups: Object.keys(potNames).map((p) =>
      group(
        potNames[p],
        bets.filter((o) => o.pot === p).map((o) => ({ x: fold(o), who: o.who }))
      )
    ),
    pooled: false,
  };
  const answered = bets.filter((o) => o.answered);
  const cellW = mean(answered, (o) => o.w as number);
  for (const o of answered) cellW.add(`${o.band}|${o.size}`, o);
  const halfRows = (suffix: string) =>
    answered
      .filter((o) => o.half.endsWith(suffix))
      .map((o) => ({ x: (o.w as number) - cellW.of(`${o.band}|${o.size}`), who: o.who }));
  const byHalf: ByPotPool = {
    what: "strength of the Horse's hand inside a band (the stronger and the weaker half of the band)",
    unit: "share of the final pot an answered river bet won minus the mean of its band and size (the first table's cell), answered bets, clustered by the betting Horse",
    groups: [group('stronger half', halfRows('a')), group('weaker half', halfRows('b'))],
    pooled: false,
  };
  const cellF = mean(bets, fold);
  for (const o of bets) cellF.add(`${o.half}|${o.size}|${o.pot}`, o);
  const weekRows = (late: boolean) =>
    bets
      .filter((o) => (o.late === true) === late)
      .map((o) => ({ x: fold(o) - cellF.of(`${o.half}|${o.size}|${o.pot}`), who: o.who }));
  const byWeek: ByPotPool = {
    what: 'when the hand was dealt (the first and the second half of the fit window)',
    unit: "share of bets folded to minus the mean of the bet's own half, size and pot class, clustered by the betting Horse",
    groups: [
      group('first half of the window', weekRows(false)),
      group('second half of the window', weekRows(true)),
    ],
    pooled: true,
  };
  return [byPot, byHalf, byWeek];
}

/** The table of a list of observations. */
export function byPotTableOf(
  obs: ByPotObservation[],
  meta: { version: string; from: string; to: string; hands: number }
) {
  const bets: Record<string, { n: number; ans: number; sw: number; sw2: number; sfw: number }> = {};
  const checks: Record<string, { n: number; sv: number; sv2: number }> = {};
  const pop: Record<string, { n: number; folds: number }> = {};
  for (const o of obs) {
    if (o.kind === 'bet') {
      for (const key of [o.big ? 'big' : 'small', 'all', `all|${o.pot}`]) {
        const c = (pop[key] ??= { n: 0, folds: 0 });
        c.n += 1;
        if (!o.answered) c.folds += 1;
      }
      if (o.band === 'x') continue;
      for (const key of [
        `${o.band}|${o.size}`,
        `${o.half}|${o.size}`,
        `${o.half}|${o.size}|${o.pot}`,
        `${o.half}|${o.size}|${o.pot}|${o.position}`,
      ]) {
        const c = (bets[key] ??= { n: 0, ans: 0, sw: 0, sw2: 0, sfw: 0 });
        c.n += 1;
        if (o.answered) {
          c.ans += 1;
          c.sw += o.w as number;
          c.sw2 += (o.w as number) ** 2;
        } else c.sfw += o.fw as number;
      }
    } else {
      for (const key of [
        `${o.band}|${o.position}`,
        `${o.half}|${o.position}`,
        `${o.half}|${o.position}|${o.pot}`,
      ]) {
        const c = (checks[key] ??= { n: 0, sv: 0, sv2: 0 });
        c.n += 1;
        c.sv += o.v as number;
        c.sv2 += (o.v as number) ** 2;
      }
    }
  }
  const sd = (s: number, s2: number, n: number) =>
    n > 1 ? Math.sqrt(Math.max(0, (s2 - (s * s) / n) / (n - 1))) : 0;
  const sorted = <T>(o: Record<string, T>) =>
    Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, o[k]])
    );
  return {
    version: meta.version,
    game: BY_POT_GAME,
    what: 'heads-up PLO4 cash river opening decisions of Horses, by the half of the hand band and by the pot at the decision in big blinds (p0 under 15, p1 15 to under 30, p2 30 to under 60, p3 60 and more): bets (n), bets answered (ans), the mean share of the final pot when answered (w, per-bet sd wsd), the mean river net over the pot when folded to (fw), and checks (n) with the mean river net over the pot (v, sd vsd); bets by band of q (the exact share of holdings that beat the hand) and size class (s <= 0.40 pot < m <= 0.75 < l), then by the half of the band (a: q at or under the band middle, the stronger half; b: the weaker), then pot class, then position; checks by band and position, then half, then pot class; pools: what the table keeps apart and what it pools, each with its test; pop: every such bet whatever the hand, by the size class of the public record of a player (small up to 0.70 pot, big above), all, and all by pot class, n and folds. Public actions and outcomes; the betting Horse own cards only to band its own decision; every opponent, no label; no PLO5 or PLO6 hand.',
    fitWindow: { from: meta.from, to: meta.to },
    source: {
      hands: meta.hands,
      bets: obs.filter((o) => o.kind === 'bet' && o.band !== 'x').length,
      betsAnyHand: obs.filter((o) => o.kind === 'bet').length,
      checks: obs.filter((o) => o.kind === 'check').length,
    },
    k: WHO_CONTINUES_K,
    recordK: WHO_CONTINUES_RECORD_K,
    minParent: WHO_CONTINUES_MIN_PARENT,
    minFoldedTo: BY_POT_MIN_FOLDED_TO,
    bandEdges: WHO_CONTINUES_BAND_EDGES,
    sizeEdges: WHO_CONTINUES_SIZE_EDGES,
    potEdgesBb: BY_POT_EDGES_BB,
    bandMids: BY_POT_BAND_MIDS,
    recordBig: WHO_CONTINUES_RECORD_BIG,
    pools: byPotPools(obs),
    pop: sorted(pop),
    bets: sorted(
      Object.fromEntries(
        Object.entries(bets).map(([k, c]) => [
          k,
          {
            n: c.n,
            ans: c.ans,
            w: c.ans > 0 ? round4(c.sw / c.ans) : 0,
            wsd: round4(sd(c.sw, c.sw2, c.ans)),
            fw: c.n > c.ans ? round4(c.sfw / (c.n - c.ans)) : 0,
          },
        ])
      )
    ),
    checks: sorted(
      Object.fromEntries(
        Object.entries(checks).map(([k, c]) => [
          k,
          { n: c.n, v: round4(c.sv / c.n), vsd: round4(sd(c.sv, c.sv2, c.n)) },
        ])
      )
    ),
  };
}

/** A band of q by its middle (the engine reads the cell of a q; any q inside the band names it). */
const BAND_MID: Record<string, number> = { b1: 0.2, b2: 0.4, b3: 0.6, b4: 0.78 };
/** A half of a band by a q inside it. */
const HALF_MID: Record<string, number> = {
  b1a: 0.15,
  b1b: 0.25,
  b2a: 0.35,
  b2b: 0.45,
  b3a: 0.55,
  b3b: 0.65,
  b4a: 0.74,
  b4b: 0.81,
};

export interface ByPotOutcomeRow {
  pot: string;
  bets: number;
  /** the fold share really seen and the stored cells' mean priced fold for the same bets */
  fold: number;
  storedFold: number;
  /** mean of (the bet's river net - the stored table's check value) over the pot, and its standard error */
  betMinusCheck: number;
  se: number;
  /** on at least `minBets` bets: the bets of this pot class lose to the check by 2 standard errors */
  losing: boolean;
  /** on at least `minBets` bets: the fold share has left the stored one by 2 standard errors and 5 points */
  foldMoved: boolean;
}

/**
 * THE WEEKLY READ BY POT CLASS (the guard of the root-cause record): in each pot class, what the river opening bets
 * of the bands really returned against the check value of the STORED table, and their fold share against the stored
 * cells' fold. The first table's read went by band only, which is how a price with no pot size passed it.
 */
export function byPotOutcomeRead(obs: ByPotObservation[], minBets = 200): ByPotOutcomeRow[] {
  const by = new Map<string, { n: number; folds: number; sf: number; s: number; s2: number }>();
  for (const o of obs) {
    if (o.kind !== 'bet' || !(o.band in BAND_MID) || !(Number(o.ratio) > 0)) continue;
    const cells = omahaRiverByPotCells(
      HALF_MID[o.half] ?? BAND_MID[o.band],
      o.ratio as number,
      o.position,
      o.potBb
    );
    if (!cells) continue;
    const r = o.ratio as number;
    const net = o.answered ? (o.w as number) * (1 + 2 * r) - r : (o.fw as number);
    const d = net - cells.v;
    const c = by.get(o.pot) ?? { n: 0, folds: 0, sf: 0, s: 0, s2: 0 };
    c.n += 1;
    if (!o.answered) c.folds += 1;
    c.sf += cells.f0;
    c.s += d;
    c.s2 += d * d;
    by.set(o.pot, c);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([pot, c]) => {
      const mean = c.s / c.n;
      const se = c.n > 1 ? Math.sqrt(Math.max(0, (c.s2 - c.n * mean * mean) / (c.n - 1)) / c.n) : 0;
      const fold = c.folds / c.n;
      const stored = c.sf / c.n;
      const foldSe = Math.sqrt((fold * (1 - fold)) / c.n);
      return {
        pot,
        bets: c.n,
        fold: round4(fold),
        storedFold: round4(stored),
        betMinusCheck: round4(mean),
        se: round4(se),
        losing: c.n >= minBets && se > 0 && mean < -2 * se,
        foldMoved: c.n >= minBets && Math.abs(fold - stored) > 2 * foldSe + 0.05,
      };
    });
}

function main(argv: string[]): number {
  const arg = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const out = arg('--out');
  const version = arg('--version');
  const from = arg('--from');
  const to = arg('--to');
  const obsOut = arg('--observations-out');
  const read = argv.includes('--read');
  const flagged = new Set(['--out', '--version', '--from', '--to', '--observations-out']);
  const pages = argv.filter((a, i) => !a.startsWith('--') && !flagged.has(argv[i - 1] ?? ''));
  if ((!read && (!out || !version || !from || !to)) || !pages.length) {
    process.stderr.write(
      'usage: omaha-river-who-continues-by-pot-fit.ts --out <file> --version <v> --from <ISO> --to <ISO> [--observations-out <file>] <page.json>...\n' +
        '       omaha-river-who-continues-by-pot-fit.ts --read <page.json>...   (the weekly read by pot class; exit 11 when a pot class loses to the check or its fold has moved)\n'
    );
    return 64;
  }
  const obs: ByPotObservation[] = [];
  const seen = new Set<string>();
  let hands = 0;
  // the middle of the window (the pooling test of the two halves of the window); the weekly read needs none
  const mid = from && to ? (Date.parse(from) + Date.parse(to)) / 2 : Number.NaN;
  for (const p of pages.sort()) {
    const rows = JSON.parse(readFileSync(p, 'utf8')) as ByPotRow[];
    for (const h of rows) {
      if (!h || seen.has(h.id)) continue;
      seen.add(h.id);
      if (String(h.gv ?? '').toLowerCase() !== BY_POT_GAME) continue;
      hands += 1;
      const at = Date.parse(String((h as { ca?: unknown }).ca ?? ''));
      for (const o of byPotObservationsOf(h)) {
        if (Number.isFinite(at) && Number.isFinite(mid)) o.late = at >= mid;
        obs.push(o);
      }
    }
  }
  if (read) {
    const rows = byPotOutcomeRead(obs);
    for (const r of rows)
      process.stdout.write(
        `${r.pot}: bets ${r.bets}, folded to ${r.fold} (stored ${r.storedFold}), bet minus check ${r.betMinusCheck} +/- ${r.se} pots${r.losing ? '  LOSING TO THE CHECK' : ''}${r.foldMoved ? '  FOLD SHARE MOVED' : ''}\n`
      );
    return rows.some((r) => r.losing || r.foldMoved) ? 11 : 0;
  }
  writeFileSync(
    out as string,
    JSON.stringify(
      byPotTableOf(obs, {
        version: version as string,
        from: from as string,
        to: to as string,
        hands,
      }),
      null,
      2
    ) + '\n'
  );
  if (obsOut)
    writeFileSync(
      obsOut,
      obs.map((o) => JSON.stringify({ ...o, who: undefined })).join('\n') + '\n'
    );
  process.stderr.write(`PLO4 hands ${hands}, river opening decisions ${obs.length}\n`);
  return 0;
}

if (process.argv[1] && /omaha-river-who-continues-by-pot-fit\.ts$/.test(process.argv[1]))
  process.exit(main(process.argv.slice(2)));
