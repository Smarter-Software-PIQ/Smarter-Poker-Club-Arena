/**
 * THE FIT of server/src/engine/HorseHoldemTournamentAllInAnswers.data.ts (PLO lead-24 worker shortcalls24, 2026-12-21;
 * option holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls).
 *
 * Reads the pull kind nlh-tournament-all-in-answers (scripts/ops/horse-measured-table-pull.mjs: public actions, stacks and the
 * equity of all ins that were shown down; no hole card) and measures, once per player's FIRST answer to a preflop all in:
 *   answers: the share that continues (calls or raises over it), by callers of the all in so far (0 / 1 / 2+), the all in's
 *     kind (first in / over a raise), the answerer's role (unposted / small blind / big blind / raised before / called
 *     before), chips to add (big blinds) and his stack share (c: the call puts him all in, h: half or more, l: less);
 *   allInShare: the all-in player's share of the pot when exactly one player called him.
 * EACH PLAYER COUNTS ONCE: a cell is the mean of its players' own rates, its error the standard error over players. A cell
 * is own with 30 players or more and no player above 30% of its answers; else the reader takes the next broader cell.
 * One table for every answerer: nobody's identity is read. Usage: node fit.mjs --pages <dir> --out <file> --from <iso> --to <iso>
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const ADD_EDGES = [3, 6, 10, 15, 25];
export const MIN_PLAYERS = 30;
export const MAX_PLAYER_SHARE = 0.3;
const VOL = new Set(['fold', 'call', 'raise', 'bet', 'all_in', 'check']);
export const addBucket = (x) => {
  const i = ADD_EDGES.findIndex((e) => x < e);
  return i < 0 ? ADD_EDGES.length : i;
};
export const shareBucket = (add, behind) =>
  add >= behind - 1e-9 ? 'c' : add / behind >= 0.5 ? 'h' : 'l';

/** Every first answer to an all in of one hand, and the all-in player's share when one player called.
 *  row: { bb, seats: [[seat, user, stack, bet]], acts: [[seat, action, amount, forced]], eq: { user: equity } } */
export function answersOf(row) {
  const bb = Number(row.bb);
  const st = new Map(
    (row.seats ?? []).map(([s, u, stack, bet]) => [
      Number(s),
      { u, bet: Number(bet) || 0, total: (Number(stack) || 0) + (Number(bet) || 0) },
    ])
  );
  const out = { answers: [], jam: null };
  if (!(bb > 0) || st.size < 2) return out;
  const posted = (kind) => Number((row.acts ?? []).find((a) => a[1] === kind)?.[0] ?? -1);
  const sb = posted('sb');
  const bbs = posted('bb');
  const raised = new Set();
  const called = new Set();
  let level = bb;
  let raises = 0;
  let jam = null;
  let callers = [];
  for (const [seat0, action, amount0, forced] of row.acts ?? []) {
    const p = st.get(Number(seat0));
    if (!p || forced || !VOL.has(action)) continue;
    const seat = Number(seat0);
    const goesOn = action !== 'fold' && action !== 'check';
    if (jam !== null) {
      const add = Math.min(level, p.total) - p.bet;
      if (add > 0) {
        const role = raised.has(seat)
          ? 'raiser'
          : called.has(seat)
            ? 'caller'
            : seat === bbs
              ? 'bb'
              : seat === sb
                ? 'sb'
                : 'open';
        out.answers.push({
          u: p.u,
          nc: Math.min(2, callers.length),
          kind: raises >= 2 ? 'over' : 'first',
          role,
          add: addBucket(add / bb),
          share: shareBucket(add, p.total - p.bet),
          go: action === 'fold' ? 0 : 1,
        });
      }
    }
    if (!goesOn) continue;
    // a call's amount is the chips added; every other amount is the street total
    const to =
      action === 'call'
        ? Math.min(level, p.total)
        : Math.max(p.bet, Math.min(Number(amount0) || 0, p.total));
    if (to > level + 1e-9) {
      raises++;
      level = to;
      raised.add(seat);
      jam = to >= p.total - 1e-6 ? { seat, kind: raises >= 2 ? 'over' : 'first' } : null;
      callers = [];
    } else {
      called.add(seat);
      if (jam !== null) callers.push(seat);
    }
    p.bet = to;
  }
  if (jam !== null && callers.length === 1) {
    const u = st.get(jam.seat).u;
    const e = row.eq?.[u];
    if (e !== null && e !== undefined && Number.isFinite(Number(e)))
      out.jam = { u, kind: jam.kind, eq: Number(e) };
  }
  return out;
}

export const cellKeysOf = (a) => [
  `${a.nc}|${a.kind}|${a.role}|${a.add}|${a.share}`,
  `${a.nc}|${a.kind}|${a.role}|${a.add}`,
  `${a.nc}|*|${a.role}|${a.add}`,
  `${a.nc}|*|*|${a.add}`,
  `${a.nc}`,
];

/** The mean of the players' own means, its standard error, players, events, the largest player's share of the events. */
export function eachPlayerOnce(byPlayer) {
  const m = [...byPlayer.values()].map(([s, n]) => s / n);
  const events = [...byPlayer.values()].reduce((x, [, n]) => x + n, 0);
  const k = m.length;
  const mean = m.reduce((a, b) => a + b, 0) / k;
  const v = k > 1 ? m.reduce((a, b) => a + (b - mean) ** 2, 0) / (k - 1) : 0;
  const top = Math.max(...[...byPlayer.values()].map(([, n]) => n)) / events;
  return { rate: mean, se: Math.sqrt(v / k), players: k, events, top };
}

export function fit(rows) {
  const cells = new Map();
  const jams = new Map();
  const add = (map, key, u, x) => {
    if (!map.has(key)) map.set(key, new Map());
    const g = map.get(key);
    const e = g.get(u) ?? [0, 0];
    e[0] += x;
    e[1] += 1;
    g.set(u, e);
  };
  for (const r of rows) {
    const o = answersOf(r);
    for (const a of o.answers) for (const k of cellKeysOf(a)) add(cells, k, a.u, a.go);
    if (o.jam) add(jams, o.jam.kind, o.jam.u, o.jam.eq);
  }
  const done = (map, min) =>
    Object.fromEntries(
      [...map.entries()]
        .map(([k, g]) => [k, eachPlayerOnce(g)])
        .filter(([, c]) => c.players >= min && c.top <= MAX_PLAYER_SHARE)
        .sort(([a], [b]) => (a < b ? -1 : 1))
    );
  return { answers: done(cells, MIN_PLAYERS), allInShare: done(jams, MIN_PLAYERS) };
}

const num = (x) => String(Number(x.toFixed(4)));
export function render(f, meta) {
  const cell = (c) =>
    `{ rate: ${num(c.rate)}, se: ${num(c.se)}, players: ${c.players}, events: ${c.events} }`;
  const block = (o) =>
    Object.entries(o)
      .map(([k, c]) => `  ${/^[a-z]+$/.test(k) ? k : `'${k}'`}: ${cell(c)},`)
      .join('\n');
  return `/**
 * GENERATED by server/scripts/holdem-tournament-all-in-answer-fit/fit.mjs (option
 * holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls). Do not edit by hand. Source: read-only pull
 * nlh-tournament-all-in-answers, No Limit Hold'em tournament hands (no satellite, no All-In-Or-Fold), window below:
 * public actions and stacks, the equity of shown all ins; no hole card, no identity. ${meta.hands} hands with an all in.
 *
 * ALL_IN_ANSWER_RATES: how often a player continues at his FIRST answer to a preflop all in. Key: callers of the all in so
 * far (0, 1, 2 = two or more) | the all in's kind (first in / over a raise) | the answerer's role (open = nothing posted,
 * sb, bb, raiser, caller) | chips to add (bucket of ALL_IN_ANSWER_ADD_EDGES, big blinds) | stack share (c = the call puts
 * him all in, h = half or more, l = less); then without the share, without the kind, without the role, callers alone.
 * ALL_IN_CALLED_SHARE: the all-in player's share of the pot when exactly one player called him.
 * EACH PLAYER COUNTS ONCE (the mean of the players' own rates; se over players). Kept: 30 players or more, no player over
 * 30% of the cell's answers.
 */
export const ALL_IN_ANSWERS_VERSION = 'holdem-tournament-all-in-answers-v1' as const;
export const ALL_IN_ANSWERS_FIT_FROM = '${meta.from}' as const;
export const ALL_IN_ANSWERS_FIT_TO = '${meta.to}' as const;
export const ALL_IN_ANSWER_ADD_EDGES: readonly number[] = [${ADD_EDGES.join(', ')}];
export interface AllInAnswerCell {
  readonly rate: number;
  readonly se: number;
  readonly players: number;
  readonly events: number;
}
export const ALL_IN_ANSWER_RATES: Readonly<Record<string, AllInAnswerCell>> = {
${block(f.answers)}
};
export const ALL_IN_CALLED_SHARE: Readonly<Record<string, AllInAnswerCell>> = {
${block(f.allInShare)}
};
`;
}

/** The rows of a pull's pages (.json arrays) or of .jsonl(.gz) files, in time order. */
export function readRows(dir) {
  const rows = [];
  for (const f of readdirSync(dir).sort()) {
    if (f.endsWith('.json')) rows.push(...JSON.parse(readFileSync(join(dir, f), 'utf8')));
    else if (/\.jsonl(\.gz)?$/.test(f)) {
      const b = readFileSync(join(dir, f));
      for (const l of (f.endsWith('.gz') ? gunzipSync(b) : b).toString('utf8').split('\n'))
        if (l) rows.push(JSON.parse(l));
    }
  }
  return rows.filter((r) => Array.isArray(r?.seats));
}

function main(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 2) o[argv[i].slice(2)] = argv[i + 1];
  const rows = readRows(o.pages);
  if (!rows.length) throw new Error('no rows');
  const f = fit(rows);
  writeFileSync(o.out, render(f, { from: o.from, to: o.to, hands: rows.length }));
  console.error(
    `fit: ${rows.length} hands, ${Object.keys(f.answers).length} answer cells -> ${o.out}`
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
  process.exit(0);
}
