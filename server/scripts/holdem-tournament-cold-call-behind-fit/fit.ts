/**
 * THE FIT of server/src/engine/HorseHoldemTournamentColdCallBehind.data.ts (PLO lead-24 worker coldcall24, 2026-12-22;
 * option holdemTournamentColdCallPricesThePlayersBehind).
 *
 * Reads the pull kind nlh-tournament-first-in-all-in (first-in-all-in-export.sql) and measures:
 *   jams:    the hand classes of a first-in all in, by the players still to act behind the jammer (1 .. 6 or more) and its size
 *            (his chips, big blinds). Every all in a Horse made, called or not (no shown-hand selection);
 *   answers: what a player still to act does once the all in HAS BEEN CALLED: calls (flat, or all in for no more than the
 *            level), moves over it, or folds; by callers so far (1, 2 or more), role, chips to add and his stack share
 *            (c: the call puts him all in, h: half his stack or more, l: less); and the strength of each part (band = twice the
 *            mean place of its classes in the call order).
 * EACH PLAYER COUNTS ONCE: a cell is the mean of its players' own rates (or class distributions), its error the standard
 * error over players. A cell is kept with 30 players or more and no player above 30% of it; else the reader takes the next
 * broader cell. Nobody's identity is read: the key only counts a player once; a person's cards are never in the pull.
 * Usage (from server/): npx tsx <this file> --pages <dir> --out <file> --from <iso> --to <iso>
 *        npx tsx <this file> --pages <dir> --check      (THE DRIFT CHECK: how often the players behind come in now, against the
 *          stored table; exit 0 as fitted, 10 WATCH, 11 REFIT; rule: docs/horse-option-authority.d/<option>.md)
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import {
  HOLDEM_CLASSES,
  holdemClassComboCount,
} from '../../src/engine/HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from '../../src/engine/HorseHoldemTournamentRaiseDefence.js';
import { coldCallAnswer } from '../../src/engine/HorseHoldemTournamentColdCallBehind.js';
import { OC_CLASS_PLACE } from '../../src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.js';

export const JAM_SIZE_EDGES = [4, 6, 10, 15];
export const JAM_MAX_BEHIND = 6;
export const ADD_EDGES = [2, 3, 4, 5, 6, 8, 10];
export const MIN_PLAYERS = 30;
/** ... and a cell of its own stack share needs more: it stands beside a broader cell with the same answer. */
export const MIN_PLAYERS_SHARE = 150;
export const MAX_PLAYER_SHARE = 0.3;
const INDEX = new Map(HOLDEM_CLASSES.map((c, i) => [c, i]));
const bucket = (x: number, edges: readonly number[]): number => {
  const i = edges.findIndex((e) => x < e);
  return i < 0 ? edges.length : i;
};

/** One hand of the pull. seats: [seat, stack, bet, in]; acts: [seat, action, amount]; who: [seat, key, horse, class, net, ev]. */
export interface ColdCallRow {
  bb: number | string;
  sbs: number | null;
  bbs: number | null;
  st: unknown[];
  seats: Array<[number, number, number, number]>;
  acts: Array<[number, string, number]>;
  who: Array<[number, string, number, string | null, number, number | null]> | null;
}
export const classIndex = (raw: string | null | undefined): number => {
  if (!raw) return -1;
  const c = raw.replace('10', 'T');
  return INDEX.get(c) ?? INDEX.get(`${c[1]}${c[0]}${c.slice(2)}`) ?? -1;
};
export interface ColdCallReads {
  jam: { u: string; behind: number; size: number; cls: number } | null;
  answers: Array<{
    u: string;
    nc: number;
    role: 'open' | 'sb' | 'bb';
    add: number;
    share: 'c' | 'h' | 'l';
    act: 'fold' | 'call' | 'shove';
    cls: number;
  }>;
}
export function readsOf(row: ColdCallRow): ColdCallReads {
  const none: ColdCallReads = { jam: null, answers: [] };
  const bb = Number(row.bb);
  const who = new Map((row.who ?? []).map((w) => [Number(w[0]), w]));
  const st = new Map(
    row.seats.map(([s, stack, bet]) => [
      Number(s),
      { total: Number(stack) + Number(bet), bet: Number(bet), stack: Number(stack) },
    ])
  );
  if (!(bb > 0) || st.size < 3 || [...st.keys()].some((s) => !who.has(s))) return none;
  // satellites play another game (a seat, not chips), and a hand without its tournament stage may be one: never read
  if (row.st?.[4] === true || row.st?.[7] == null) return none;
  const k = row.acts.findIndex((a) => a[1] === 'all_in');
  if (k < 0) return none;
  const js = Number(row.acts[k][0]);
  const jammer = st.get(js);
  if (!jammer || !(jammer.total > Math.max(...[...st.values()].map((x) => x.bet)) + 1e-6))
    return none;
  const before = new Set(row.acts.slice(0, k).map((a) => Number(a[0])));
  const behind = [...st].filter(([s, x]) => s !== js && !before.has(s) && x.stack > 1e-3).length;
  const w = who.get(js)!;
  const out: ColdCallReads = {
    jam: { u: w[1], behind, size: jammer.total / bb, cls: w[2] === 1 ? classIndex(w[3]) : -1 },
    answers: [],
  };
  const level = jammer.total;
  const acted = new Set<number>([js]);
  let callers = 0;
  for (const [seat0, action, amount0] of row.acts.slice(k + 1)) {
    const seat = Number(seat0);
    const p = st.get(seat);
    if (!p || acted.has(seat)) break;
    acted.add(seat);
    const add = Math.min(level, p.total) - p.bet;
    const go = action !== 'fold';
    const over =
      (action === 'raise' || action === 'all_in') &&
      p.total > level * 1.0001 &&
      Number(amount0) > level * 1.0001 + 0.01 * bb;
    if (callers >= 1 && add > 0) {
      const y = who.get(seat)!;
      out.answers.push({
        u: y[1],
        nc: Math.min(2, callers),
        role: seat === Number(row.bbs) ? 'bb' : seat === Number(row.sbs) ? 'sb' : 'open',
        add: add / bb,
        share: add >= p.stack - 1e-6 ? 'c' : add / p.stack >= 0.5 ? 'h' : 'l',
        act: !go ? 'fold' : over ? 'shove' : 'call',
        cls: y[2] === 1 ? classIndex(y[3]) : -1,
      });
    }
    if (over) break; // the next answers are to another all in
    if (go) callers++;
  }
  return out;
}

export const answerKeys = (a: {
  nc: number;
  role: string;
  add: number;
  share: string;
}): string[] => {
  const e = bucket(a.add, ADD_EDGES);
  return [
    `${a.nc}|${a.role}|${e}|${a.share}`,
    `${a.nc}|${a.role}|${e}`,
    `*|${a.role}|${e}`,
    `*|*|${e}`,
  ];
};
export const jamKeys = (j: { behind: number; size: number }): string[] => {
  const b = Math.min(JAM_MAX_BEHIND, Math.max(1, j.behind));
  return [`${b}|${bucket(j.size, JAM_SIZE_EDGES)}`, `${b}`, '*'];
};
type Tally = Map<string, Map<string, number[]>>;
const tally = (m: Tally, key: string, u: string, size: number): number[] => {
  let g = m.get(key);
  if (!g) m.set(key, (g = new Map()));
  let v = g.get(u);
  if (!v) g.set(u, (v = new Array(size).fill(0)));
  return v;
};
const meanSe = (x: number[]): [number, number] => {
  const m = x.reduce((a, b) => a + b, 0) / x.length;
  const v = x.length > 1 ? x.reduce((a, b) => a + (b - m) ** 2, 0) / (x.length - 1) : 0;
  return [m, Math.sqrt(v / x.length)];
};
export interface JamCell {
  players: number;
  jams: number;
  band: number;
  bandSe: number;
  shares: number[];
  eqSe: number;
}
export interface AnswerCell {
  call: number;
  callSe: number;
  shove: number;
  shoveSe: number;
  callBand: number | null;
  shoveBand: number | null;
  players: number;
  events: number;
}
export function fit(rows: readonly ColdCallRow[]): {
  jams: Record<string, JamCell>;
  answers: Record<string, AnswerCell>;
} {
  const jt: Tally = new Map();
  const at: Tally = new Map();
  const bt: Tally = new Map();
  for (const r of rows) {
    const o = readsOf(r);
    if (o.jam && o.jam.cls >= 0)
      for (const k of jamKeys(o.jam)) tally(jt, k, o.jam.u, 169)[o.jam.cls]++;
    for (const a of o.answers)
      for (const k of answerKeys(a)) {
        const v = tally(at, k, a.u, 3);
        v[0]++;
        if (a.act === 'call') v[1]++;
        if (a.act === 'shove') v[2]++;
        if (a.act !== 'fold' && a.cls >= 0) {
          const b = tally(bt, `${k}#${a.act}`, a.u, 2);
          b[0]++;
          b[1] += 2 * OC_CLASS_PLACE[a.cls];
        }
      }
  }
  const kept = (g: Map<string, number[]>, n: (v: number[]) => number): boolean => {
    const c = [...g.values()].map(n);
    const all = c.reduce((a, b) => a + b, 0);
    return g.size >= MIN_PLAYERS && Math.max(...c) / all <= MAX_PLAYER_SHARE;
  };
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const jams: Record<string, JamCell> = {};
  for (const [k, g] of [...jt].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!kept(g, sum)) continue;
    const own = [...g.values()].map((v) => v.map((x) => x / sum(v)));
    const shares = HOLDEM_CLASSES.map((_, i) => own.reduce((a, d) => a + d[i], 0) / own.length);
    // the error of a hand's equity against the cell, over the players' own ranges: the root mean square over the 169 classes
    const eqSe = Math.sqrt(
      HOLDEM_CLASSES.reduce(
        (a, _, h) =>
          a +
          meanSe(
            own.map((d) => d.reduce((b, x, v) => (x > 0 ? b + x * classVsClassEquity(h, v) : b), 0))
          )[1] **
            2,
        0
      ) / 169
    );
    // the cell in one number, for the drift read: twice the mean place of its classes in the call order
    const [band, bandSe] = meanSe(
      own.map((d) => d.reduce((a, x, i) => a + 2 * x * OC_CLASS_PLACE[i], 0))
    );
    jams[k] = {
      players: g.size,
      jams: [...g.values()].reduce((a, v) => a + sum(v), 0),
      band,
      bandSe,
      shares,
      eqSe,
    };
  }
  const answers: Record<string, AnswerCell> = {};
  for (const [k, g] of [...at].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!kept(g, (v) => v[0]) || (k.split('|').length === 4 && g.size < MIN_PLAYERS_SHARE))
      continue;
    const [call, callSe] = meanSe([...g.values()].map((v) => v[1] / v[0]));
    const [shove, shoveSe] = meanSe([...g.values()].map((v) => v[2] / v[0]));
    const band = (act: string): number | null => {
      const b = bt.get(`${k}#${act}`);
      return b && kept(b, (v) => v[0]) ? meanSe([...b.values()].map((v) => v[1] / v[0]))[0] : null;
    };
    answers[k] = {
      call,
      callSe,
      shove,
      shoveSe,
      callBand: band('call'),
      shoveBand: band('shove'),
      players: g.size,
      events: [...g.values()].reduce((a, v) => a + v[0], 0),
    };
  }
  return { jams, answers };
}

const num = (x: number, d = 4): string => String(Number(x.toFixed(d)));
/** A cell's classes as one digit each (0 to 9, a to z): the weight of a hand of the class, the heaviest = z. */
export const densityOf = (shares: readonly number[]): string => {
  const w = shares.map((x, i) => x / holdemClassComboCount(HOLDEM_CLASSES[i]));
  const max = Math.max(...w);
  return w.map((x) => Math.round((35 * x) / max).toString(36)).join('');
};
export function render(
  f: ReturnType<typeof fit>,
  meta: { from: string; to: string; hands: number }
): string {
  const jams = Object.entries(f.jams).map(
    ([k, c]) =>
      `  '${k}': [\n    '${densityOf(c.shares)}',\n    ${num(c.eqSe)},\n    ${num(c.band, 3)},\n    ${num(c.bandSe, 3)},\n    ${c.players},\n    ${c.jams},\n  ],`
  );
  const answers = Object.entries(f.answers).map(
    ([k, c]) =>
      `  '${k}': [${[num(c.call), num(c.callSe), num(c.shove), num(c.shoveSe), c.callBand === null ? 'null' : num(c.callBand, 3), c.shoveBand === null ? 'null' : num(c.shoveBand, 3), c.players, c.events].join(', ')}],`
  );
  return `/**
 * GENERATED by server/scripts/holdem-tournament-cold-call-behind-fit/fit.ts (option
 * holdemTournamentColdCallPricesThePlayersBehind). Do not edit by hand. Source: read-only pull
 * nlh-tournament-first-in-all-in, No Limit Hold'em tournament hands (no satellite, no All-In-Or-Fold, 3 or more dealt) whose
 * first voluntary action is an all in, window below: public actions and stacks, a Horse's own hand class, never a person's.
 * ${meta.hands} hands read.
 *
 * COLD_CALL_JAMS: the hand classes of a first-in all in. Key: players still to act behind the jammer (1 .. 6 = six or more) |
 * its size (bucket of COLD_CALL_JAM_SIZE_EDGES, big blinds); then the players behind alone; then all. Value: one digit a class
 * (HOLDEM_CLASSES order, base 36, the weight of a hand of the class, the heaviest = z), the error of a hand's equity against the
 * cell, the band (twice the mean place of its classes in the call order) and its error, players, all ins.
 * COLD_CALL_ANSWERS: what a player still to act does once the all in has been called. Key: callers so far (1, 2 = two or more) |
 * role (open = nothing posted, sb, bb) | chips to add (bucket of COLD_CALL_ADD_EDGES, big blinds) | stack share (c = the call puts
 * him all in, h = half or more, l = less); then without the share, without the callers, without the role. Value: call (flat, or
 * all in for no more than the level) and its error, shove (over it) and its error, the band of each part, players, answers.
 * EACH PLAYER COUNTS ONCE (the mean of the players' own rates; errors over players). Kept: ${MIN_PLAYERS} players or more (${MIN_PLAYERS_SHARE} for a
 * cell of its own stack share), no player over 30%.
 */
export const COLD_CALL_BEHIND_VERSION = 'holdem-tournament-cold-call-behind-v1' as const;
export const COLD_CALL_FIT_FROM = '${meta.from}' as const;
export const COLD_CALL_FIT_TO = '${meta.to}' as const;
export const COLD_CALL_JAM_SIZE_EDGES: readonly number[] = [${JAM_SIZE_EDGES.join(', ')}];
export const COLD_CALL_JAM_MAX_BEHIND = ${JAM_MAX_BEHIND};
export const COLD_CALL_ADD_EDGES: readonly number[] = [${ADD_EDGES.join(', ')}];
/** digits, equity error, band, band error, players, all ins */
export type ColdCallJamCell = readonly [string, number, number, number, number, number];
/** call, its error, shove, its error, call band, shove band, players, answers */
export type ColdCallAnswerCell = readonly [
  number,
  number,
  number,
  number,
  number | null,
  number | null,
  number,
  number,
];
export const COLD_CALL_JAMS: Readonly<Record<string, ColdCallJamCell>> = {
${jams.join('\n')}
};
export const COLD_CALL_ANSWERS: Readonly<Record<string, ColdCallAnswerCell>> = {
${answers.join('\n')}
};
`;
}

/** The option gives a call up only if it still loses with the answers behind at this share of the table's
 *  (COLD_CALL_BEHIND_RATE_MARGIN); below it the table no longer holds and must be refitted. */
export const REFIT_BELOW = 0.75;
export const WATCH_OUTSIDE = 0.12;
export interface DriftRead {
  ratio: number;
  se: number;
  players: number;
  answers: number;
  verdict: 'as_fitted' | 'watch' | 'refit';
}
/** How often the players behind come in, over what the stored table says for the same answers, each player once. */
export function driftOf(rows: readonly ColdCallRow[]): DriftRead {
  const by = new Map<string, [number, number]>();
  let answers = 0;
  for (const r of rows)
    for (const a of readsOf(r).answers) {
      const t = coldCallAnswer(
        a.nc,
        a.role,
        a.add,
        a.share === 'c' ? a.add : a.share === 'h' ? a.add * 1.5 : a.add * 4
      );
      const v = by.get(a.u) ?? [0, 0];
      v[0] += a.act === 'fold' ? 0 : 1;
      v[1] += t.call + t.shove;
      by.set(a.u, v);
      answers++;
    }
  const v = [...by.values()];
  const seen = v.reduce((a, x) => a + x[0], 0);
  const said = v.reduce((a, x) => a + x[1], 0);
  const ratio = seen / said;
  // each player one cluster
  const se = Math.sqrt(v.reduce((a, x) => a + (x[0] - ratio * x[1]) ** 2, 0)) / said;
  const verdict =
    ratio - 2 * se < REFIT_BELOW
      ? 'refit'
      : Math.abs(ratio - 1) > WATCH_OUTSIDE + 2 * se
        ? 'watch'
        : 'as_fitted';
  return { ratio, se, players: v.length, answers, verdict };
}

/** The rows of a pull's pages (.json arrays) or of .jsonl(.gz) files, in time order. */
export function readRows(dir: string): ColdCallRow[] {
  const rows: ColdCallRow[] = [];
  for (const f of readdirSync(dir).sort()) {
    if (f.endsWith('.json')) rows.push(...JSON.parse(readFileSync(join(dir, f), 'utf8')));
    else if (/\.jsonl(\.gz)?$/.test(f)) {
      const b = readFileSync(join(dir, f));
      for (const l of (f.endsWith('.gz') ? gunzipSync(b) : b).toString('utf8').split('\n'))
        if (l) rows.push(JSON.parse(l));
    }
  }
  return rows.filter((r) => Array.isArray(r?.seats) && Array.isArray(r?.acts));
}

function main(argv: string[]): void {
  const o: Record<string, string> = {};
  if (argv.includes('--check')) {
    const d = driftOf(readRows(argv[argv.indexOf('--pages') + 1]));
    console.log(
      `cold call, players behind: they come in ${d.ratio.toFixed(3)} +/- ${d.se.toFixed(3)} times as often as the table says (${d.answers} answers, ${d.players} players): ${d.verdict.toUpperCase()}`
    );
    process.exit(d.verdict === 'refit' ? 11 : d.verdict === 'watch' ? 10 : 0);
  }
  for (let i = 0; i < argv.length; i += 2) o[argv[i].slice(2)] = argv[i + 1];
  let rows = readRows(o.pages);
  if (o.days)
    rows = rows.filter((r) =>
      o.days.split(',').includes(chicagoDay((r as unknown as { t: string }).t))
    );
  if (!rows.length) throw new Error('no rows');
  const f = fit(rows);
  writeFileSync(o.out, render(f, { from: o.from, to: o.to, hands: rows.length }));
  console.error(
    `fit: ${rows.length} hands, ${Object.keys(f.jams).length} jam cells, ${Object.keys(f.answers).length} answer cells -> ${o.out}`
  );
}
/** MMDD in Chicago (UTC-6) of an MMDDHHMM UTC stamp: held-out-day checks of the price (--days), never the shipped table. */
const chicagoDay = (t: string): string => {
  const d = new Date(
    Date.UTC(2026, Number(t.slice(0, 2)) - 1, Number(t.slice(2, 4)), Number(t.slice(4, 6)) - 6)
  );
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
};
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
  process.exit(0);
}
