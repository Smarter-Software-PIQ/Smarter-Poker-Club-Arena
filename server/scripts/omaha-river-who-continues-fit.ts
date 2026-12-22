/**
 * THE FIT OF HorseOmahaRiverWhoContinuesTables.json (PLO lead-24 worker omahabluff25, 2026-12-22): what a heads-up
 * PLO4/PLO5/PLO6 cash river opening bet by a Horse really returned when it was answered, how often it was folded to,
 * and what a river check really returned, by the betting Horse's hand band (q, the exact share of holdings that beat
 * it), the bet's size class and position. Read by the default-off omahaRiverOpeningBetIsPricedOnWhoContinues
 * (HorseOmahaRiverWhoContinues.ts).
 *
 * INPUT: pages of scripts/ops/horse-measured-table-pull.mjs --kind plo-river-openings (public actions, the chips each
 * seat put in and got back, and a Horse's own dealt cards: scripts/ops/horse-audit-own-cards.mjs). A Horse's own cards
 * are used ONLY to place that Horse's own decision in a band (rule 3 of that module). No opponent card is read, no
 * person/Horse label of the opponent is read: every opponent counts the same.
 *
 *   npx tsx scripts/omaha-river-who-continues-fit.ts --out <file> --version <v> --from <ISO> --to <ISO> <page.json>...
 *   (run from server/; or through scripts/ops/horse-measured-table-refit.mjs, fit id omaha-river-who-continues)
 *   npx tsx scripts/omaha-river-who-continues-fit.ts --read <page.json>...
 *   THE WEEKLY READ: by band, what the river opening bets really returned against the stored table's check value;
 *   exit 11 when a band's bets lose to the check by 2 standard errors (whoContinuesOutcomeRead).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { Card } from '../src/types.js';
import {
  omahaRiverWhoContinuesCells,
  omahaRiverWhoContinuesQ,
} from '../src/engine/HorseOmahaRiverWhoContinues.js';

export const WHO_CONTINUES_BAND_EDGES = [0.1, 0.3, 0.5, 0.7, 0.85];
export const WHO_CONTINUES_SIZE_EDGES = [0.4, 0.75];
export const WHO_CONTINUES_K = 40;
/** The size split of a player's public river fold record (OPPONENT-HUD x.foldToBet small / big). */
export const WHO_CONTINUES_RECORD_BIG = 0.7;
export const WHO_CONTINUES_MIN_PARENT = 30;
/**
 * The answers at which a player's own lifetime river record weighs as much as the population cell. Not fitted here
 * (the stored records are not in the pull): measured once on 8,193 recorded bets of Dec 15-21 against the stored
 * records (lane record omahabluff25, src/ktest.py): Brier 0.2447 at 75.9, 0.2259 at 1,200, 0.2245 at 3,000, 0.2241
 * with no record. 3,000 is the smallest of the grid within 0.0005 of the best.
 */
export const WHO_CONTINUES_RECORD_K = 3000;
const GAMES = ['plo4', 'plo5', 'plo6'];
const WAGER = new Set(['bet', 'raise', 'all_in']);
const ANSWER = new Set(['fold', 'call', 'raise', 'all_in']);
const SUIT: Record<string, Card['suit']> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

/** "Ts", "10s" or { rank, suit } -> Card; null when it is not a card. */
export function cardOf(x: unknown): Card | null {
  if (x && typeof x === 'object') {
    const o = x as { rank?: unknown; suit?: unknown };
    const r = String(o.rank ?? '')
      .toUpperCase()
      .replace('10', 'T');
    const s = String(o.suit ?? '').toLowerCase();
    const suit = SUIT[s[0]];
    return '23456789TJQKA'.includes(r) && r.length === 1 && suit
      ? ({ rank: r, suit } as Card)
      : null;
  }
  // "Ts", "10s", "Tspades": the rank, then the suit by its first letter
  const t = String(x ?? '').replace(/^10/, 'T');
  if (t.length < 2) return null;
  const r = t[0].toUpperCase();
  const suit = SUIT[t[1].toLowerCase()];
  return '23456789TJQKA'.includes(r) && suit ? ({ rank: r, suit } as Card) : null;
}

export interface WhoContinuesRow {
  id: string;
  gv: string;
  pot?: number;
  board: unknown[];
  /** [seat, userId] of every dealt seat */
  pl: [number, string][];
  /** seats that folded before the river */
  pre: number[];
  /** river actions in order: [seat, action, amount, pot before it, to call] */
  ra: [number, string, number | null, number | null, number | null][];
  /** the first river node's seats: [seat, stack, street bet, chips put in before, ...] */
  sn: number[][] | null;
  /** userId -> [chips put in, chips returned] over the hand */
  fx: Record<string, [number, number]> | null;
  /** a Horse's own dealt cards by userId (Horses only) */
  own: Record<string, unknown[]> | null;
}

export interface WhoContinuesObservation {
  game: string;
  band: string;
  position: 'ip' | 'oop';
  kind: 'bet' | 'check';
  /** bet: size class, answered, the share of the final pot when answered */
  size?: 's' | 'm' | 'l';
  /** bet: the bet over the pot */
  ratio?: number;
  /** bet: the size class of a player's public record (big: over 0.70 pot) */
  big?: boolean;
  answered?: boolean;
  w?: number;
  /** bet folded to: the river net over the pot (the pot less what the house took) */
  fw?: number;
  /** check: river net over the pot */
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

/** The river opening decisions of one hand's Horses (each Horse's first river action with nothing to call). */
export function observationsOf(h: WhoContinuesRow): WhoContinuesObservation[] {
  const out: WhoContinuesObservation[] = [];
  const game = String(h.gv ?? '').toLowerCase();
  if (!GAMES.includes(game)) return out;
  const N = Number(game[3]);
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
    if (cards.length !== N || cards.some((c) => !c)) continue;
    const fx = h.fx?.[me[1]];
    const before = node.get(seat)?.[3];
    if (!fx || !Number.isFinite(Number(fx[0])) || !Number.isFinite(Number(before))) continue;
    const q = omahaRiverWhoContinuesQ(cards as Card[], board as Card[], []);
    if (q === null) continue;
    // outside every band ('x'): the bet still counts in the population fold cells, and nowhere else
    const band = bandOf(q) ?? 'x';
    if (band === 'x' && action === 'check') continue;
    const position: 'ip' | 'oop' = ra.slice(0, i).some((a) => a[0] === him[0] && a[1] === 'check')
      ? 'ip'
      : 'oop';
    const net = Number(fx[1] ?? 0) - (Number(fx[0]) - Number(before));
    const P = Number(pot);
    if (action === 'check') {
      out.push({ game, band, position, kind: 'check', v: clamp(net / P, -2, 3), hand: h.id });
      continue;
    }
    const B = Math.min(Number(amount ?? 0), Number(node.get(him[0])?.[1] ?? 0));
    if (!(B > 0)) continue;
    const next = ra.slice(i + 1).find((a) => a[0] === him[0] && ANSWER.has(a[1]));
    if (!next) continue;
    const answered = next[1] !== 'fold';
    out.push({
      game,
      band,
      position,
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

/** The table of a list of observations. */
export function tableOf(
  obs: WhoContinuesObservation[],
  meta: { version: string; from: string; to: string; hands: number }
) {
  const bets: Record<string, { n: number; ans: number; sw: number; sw2: number; sfw: number }> = {};
  const checks: Record<string, { n: number; sv: number; sv2: number }> = {};
  const pop: Record<string, { n: number; folds: number }> = {};
  for (const o of obs) {
    if (o.kind === 'bet') {
      for (const key of [`${o.game}|${o.big ? 'big' : 'small'}`, `${o.game}|all`]) {
        const c = (pop[key] ??= { n: 0, folds: 0 });
        c.n += 1;
        if (!o.answered) c.folds += 1;
      }
      if (o.band === 'x') continue;
      for (const key of [
        `all|${o.band}|${o.size}`,
        `${o.game}|${o.band}|${o.size}`,
        `${o.game}|${o.band}|${o.size}|${o.position}`,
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
      for (const key of [`all|${o.band}|${o.position}`, `${o.game}|${o.band}|${o.position}`]) {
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
    what: 'heads-up PLO4/PLO5/PLO6 cash river opening decisions of Horses: bets (n), bets answered (ans), the mean share of the final pot when answered (w, per-bet sd wsd), the mean river net over the pot when folded to (fw), and checks (n) with the mean river net over the pot (v, sd vsd); pop: every such bet whatever the hand, by game and the size class of the public record of a player (small up to 0.70 pot, big above), n and folds; bets and checks by game, band of q (the exact share of holdings that beat the hand), size class (s <= 0.40 pot < m <= 0.75 < l) and position; all = the three games together. Public actions and outcomes; the betting Horse own cards only to band its own decision; every opponent, no label.',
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
    bandEdges: WHO_CONTINUES_BAND_EDGES,
    sizeEdges: WHO_CONTINUES_SIZE_EDGES,
    recordBig: WHO_CONTINUES_RECORD_BIG,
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

export interface WhoContinuesOutcomeRow {
  band: string;
  bets: number;
  fold: number;
  /** mean of (the bet's river net - the stored table's check value) over the pot, and its standard error */
  betMinusCheck: number;
  se: number;
  /** the bets of this band lose to the check by 2 standard errors or more on at least `minBets` bets */
  losing: boolean;
}

/**
 * THE WEEKLY READ (the guard of docs/horse-root-causes.d/the-river-bluff-classifier-looked-only-at-wins-under-half-
 * when-called.md): what did the river opening bets of each band really return against what a check returns in the
 * STORED table (the engine's own cells)? A band whose bets lose to the check by 2 standard errors is what the live
 * river price failed to see for four weeks. Outcomes only; no opponent card.
 */
export function whoContinuesOutcomeRead(
  obs: WhoContinuesObservation[],
  minBets = 200
): WhoContinuesOutcomeRow[] {
  const by = new Map<string, { n: number; folds: number; s: number; s2: number }>();
  for (const o of obs) {
    if (o.kind !== 'bet' || !(o.band in BAND_MID) || !(Number(o.ratio) > 0)) continue;
    const cells = omahaRiverWhoContinuesCells(
      o.game,
      BAND_MID[o.band],
      o.ratio as number,
      o.position
    );
    if (!cells) continue;
    const r = o.ratio as number;
    const net = o.answered ? (o.w as number) * (1 + 2 * r) - r : (o.fw as number);
    const d = net - cells.v;
    const c = by.get(o.band) ?? { n: 0, folds: 0, s: 0, s2: 0 };
    c.n += 1;
    if (!o.answered) c.folds += 1;
    c.s += d;
    c.s2 += d * d;
    by.set(o.band, c);
  }
  return [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([band, c]) => {
      const mean = c.s / c.n;
      const se = c.n > 1 ? Math.sqrt(Math.max(0, (c.s2 - c.n * mean * mean) / (c.n - 1)) / c.n) : 0;
      return {
        band,
        bets: c.n,
        fold: round4(c.folds / c.n),
        betMinusCheck: round4(mean),
        se: round4(se),
        losing: c.n >= minBets && se > 0 && mean < -2 * se,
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
      'usage: omaha-river-who-continues-fit.ts --out <file> --version <v> --from <ISO> --to <ISO> [--observations-out <file>] <page.json>...\n' +
        '       omaha-river-who-continues-fit.ts --read <page.json>...   (the weekly read; exit 11 when a band loses to the check)\n'
    );
    return 64;
  }
  const obs: WhoContinuesObservation[] = [];
  const seen = new Set<string>();
  for (const p of pages.sort()) {
    const rows = JSON.parse(readFileSync(p, 'utf8')) as WhoContinuesRow[];
    for (const h of rows) {
      if (!h || seen.has(h.id)) continue;
      seen.add(h.id);
      for (const o of observationsOf(h)) obs.push(o);
    }
  }
  if (read) {
    const rows = whoContinuesOutcomeRead(obs);
    for (const r of rows)
      process.stdout.write(
        `${r.band}: bets ${r.bets}, folded to ${r.fold}, bet minus check ${r.betMinusCheck} +/- ${r.se} pots${r.losing ? '  LOSING TO THE CHECK' : ''}\n`
      );
    return rows.some((r) => r.losing) ? 11 : 0;
  }
  writeFileSync(
    out as string,
    JSON.stringify(
      tableOf(obs, {
        version: version as string,
        from: from as string,
        to: to as string,
        hands: seen.size,
      }),
      null,
      2
    ) + '\n'
  );
  if (obsOut) writeFileSync(obsOut, obs.map((o) => JSON.stringify(o)).join('\n') + '\n');
  process.stderr.write(`hands ${seen.size}, river opening decisions in the bands ${obs.length}\n`);
  return 0;
}

if (process.argv[1] && /omaha-river-who-continues-fit\.ts$/.test(process.argv[1]))
  process.exit(main(process.argv.slice(2)));
