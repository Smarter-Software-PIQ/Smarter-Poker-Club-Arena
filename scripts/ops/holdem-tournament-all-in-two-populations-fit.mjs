/**
 * PEOPLE AND HORSES APART: HOW THEY ANSWER A PREFLOP ALL IN, AND WHAT THEY MOVE ALL IN WITH (lane worker people27, 2026-12-26;
 * option holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses). One run writes one table of ONE population:
 *   server/src/engine/HorseHoldemTournamentAllInAnswers{People,Horses}.data.ts
 *   server/src/engine/HorseHoldemTournamentAllInRanges{People,Horses}.data.ts
 * Root cause: docs/horse-root-causes.d/the-all-in-call-price-pooled-people-and-horses.md.
 *
 *   node --experimental-strip-types scripts/ops/holdem-tournament-all-in-two-populations-fit.mjs answers --population people|horses
 *        --horses <ids.json> --pages <dir>[,<dir>] --from <iso> --to <iso> --out <file> [--called <stored data file>]
 *        called: pages pulled without the recorded equity cannot give CALLED_SHARE; those cells are then taken over unchanged
 *   ... ranges --population people|horses (--pages <dir>[,<dir>] | --jams <file.jsonl>) --from <iso> --to <iso> --out <file>
 *        pages: people = pull kind nlh-shown (shown, not mucked cards), Horses = nlh-tournament-first-in (a Horse's own class)
 *
 * ANSWERS: rows of the pull kind nlh-tournament-all-in-answers, read by that fit's own answersOf (a player's FIRST answer to a
 * preflop all in; an answer the clock made is left out). The account list says who is a Horse; an answer of the other
 * population is dropped before any cell is touched, so no cell can hold both.
 *  HORSES (163,650 answers) keep cells: the weighted mean of the players' own rates, a player's weight capped so that nobody holds
 *  over a fifth of the cell; MEASURED = 60 answers, 12 players, an error of 0.07 or less; pulled with the weight of ten players
 *  to the MEASURED neighbour sizes of the same key (a cell with a stack share: to the same cell without it), never to a mean of
 *  all sizes. A cell that is not measured is not written: the reader takes the next broader cell.
 *  PEOPLE (3,965 answers) are one weighted logistic regression: role, size, callers so far, first in or over a raise, and a
 *  straight-line change of role with size for the big blind and for chips in by choice; ridge 1; a person's weight capped at a
 *  fifth. Their cells are thin where it matters, and a thin cell used to read a mean of OTHER roles and sizes: under 3 big blinds
 *  to add that said 0.35 where they go on 0.43. Judged on people left out of the fit (lane people27, DEFS-D and its amendments).
 *
 * RANGES: one line per all-in raise with known cards ({ u, role, d, nb, cls }, class by NAME: two libraries number the
 * classes differently). Each player once (the mean of his own class distribution); eq by the engine's class table, card
 * removal left out; error by 400 player resamples, seed 12345. Kept: 60 all ins, 20 players.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ADD_EDGES,
  answersOf,
  cellKeysOf,
  readRows,
} from '../../server/scripts/holdem-tournament-all-in-answer-fit/fit.mjs';
import { personCap } from './holdem-tournament-people-open-answer-fit.mjs';
import { parseHand, playersBehind } from './horse-hand-audit-holdem-lib.mjs';
import { classOf, className } from './horse-hand-audit-holdem-eval.mjs';

export const ANSWER_GATES = Object.freeze({ minN: 60, minPlayers: 12, seMax: 0.07, share: 0.2 });
export const RANGE_GATES = Object.freeze({ minJams: 60, minPlayers: 20 });
export const PARENT_PLAYERS = 10;
export const BOOTSTRAPS = 400;
/** The part of an account id the pulls carry. */
export const idKey = (u) => String(u).slice(0, 12);

/** One cell: [player, value] rows -> the capped mean, its error over players. Null: too few players for the cap. */
export function cappedMean(rows) {
  const by = new Map();
  for (const [u, y] of rows) {
    const c = by.get(u) ?? [0, 0];
    c[0] += y;
    c[1] += 1;
    by.set(u, c);
  }
  const players = [...by.values()];
  const cap =
    players.length > 1
      ? personCap(
          players.map(([, n]) => n),
          ANSWER_GATES.share
        )
      : null;
  if (!cap) return null;
  const w = players.map(([, n]) => Math.min(n, cap));
  const W = w.reduce((a, b) => a + b, 0);
  const mean = players.reduce((a, [s, n], i) => a + (w[i] * s) / n, 0) / W;
  const G = players.length;
  const ss = players.reduce((a, [s, n], i) => a + (w[i] * (s / n - mean)) ** 2, 0);
  return {
    mean,
    se: Math.sqrt((ss * G) / (G - 1)) / W,
    players: G,
    events: rows.length,
    eff: (W * W) / w.reduce((a, b) => a + b * b, 0),
    topWeight: Math.max(...w) / W,
  };
}
const measured = (c) =>
  c !== null &&
  c.events >= ANSWER_GATES.minN &&
  c.players >= ANSWER_GATES.minPlayers &&
  c.se <= ANSWER_GATES.seMax;

/** The answer cells of ONE population. `population` says whose rows are kept; `isHorse` is asked of every id. */
export function fitAnswers(rows, population, isHorse) {
  if (population !== 'people' && population !== 'horses')
    throw new Error('population: people | horses');
  const mine = (u) => isHorse(idKey(u)) === (population === 'horses');
  const levels = [new Map(), new Map(), new Map(), new Map(), new Map()];
  const parent = new Map();
  const shares = new Map();
  let hands = 0;
  let answers = 0;
  const push = (map, k, u, y) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push([idKey(u), y]);
  };
  for (const r of rows) {
    const o = answersOf(r);
    let any = false;
    for (const a of o.answers) {
      if (!mine(a.u)) continue;
      any = true;
      answers++;
      const keys = cellKeysOf(a).reverse(); // broad to fine
      keys.forEach((k, i) => {
        push(levels[i], k, a.u, a.go);
        if (i > 0) parent.set(k, keys[i - 1]);
      });
    }
    if (o.jam && mine(o.jam.u)) {
      any = true;
      push(shares, o.jam.kind, o.jam.u, o.jam.eq);
    }
    if (any) hands++;
  }
  const cells = {};
  const raw = {};
  const thin = {};
  for (const level of levels)
    for (const k of [...level.keys()].sort()) {
      const c = cappedMean(level.get(k));
      if (!measured(c)) {
        thin[k] = {
          events: level.get(k).length,
          players: new Set(level.get(k).map(([u]) => u)).size,
        };
        continue;
      }
      raw[k] = c;
    }
  for (const [k, c] of Object.entries(raw)) {
    const to = pullOf(k, raw, parent);
    const rate =
      to === null ? c.mean : (c.eff * c.mean + PARENT_PLAYERS * to) / (c.eff + PARENT_PLAYERS);
    cells[k] = { rate, measured: c.mean, se: c.se, players: c.players, events: c.events };
  }
  const called = {};
  for (const [k, v] of shares) {
    const c = cappedMean(v);
    if (measured(c))
      called[k] = {
        rate: c.mean,
        measured: c.mean,
        se: c.se,
        players: c.players,
        events: c.events,
      };
  }
  return { cells, called, thin, hands, answers };
}

/** What a measured cell is pulled to: its measured neighbour sizes, or for a stack-share cell the same cell without the share. */
function pullOf(key, raw, parent) {
  const at = key.split('|');
  if (at.length === 1) return null;
  if (at.length === 5) return raw[parent.get(key)]?.mean ?? null;
  const near = [-1, 1]
    .map((d) => raw[[...at.slice(0, 3), String(Number(at[3]) + d)].join('|')])
    .filter((c) => c !== undefined);
  const w = near.reduce((a, c) => a + c.eff, 0);
  return near.length ? near.reduce((a, c) => a + c.eff * c.mean, 0) / w : null;
}

// ---------------------------------------------------------------- people: one model instead of thin cells
export const MODEL_ROLES = ['open', 'sb', 'bb', 'raiser', 'caller'];
/** The terms of one answer (25 big blinds and more read as 15 to 25). */
export function termsOf(a) {
  const inByChoice = a.role === 'raiser' || a.role === 'caller' ? 1 : 0;
  const size = Math.min(4, a.add);
  const line = size - 2;
  const bb = a.role === 'bb' ? 1 : 0;
  const is = (x) => (x ? 1 : 0);
  return [
    1,
    is(a.role === 'sb'),
    bb,
    inByChoice,
    is(size === 0),
    is(size === 1),
    is(size === 3),
    is(size === 4),
    is(a.nc === 1),
    is(a.nc === 2),
    is(a.kind === 'over'),
    bb * line,
    inByChoice * line,
  ];
}
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const dot = (b, x) => x.reduce((a, v, i) => a + v * b[i], 0);
/** Solve A d = g (A symmetric positive definite), by elimination. */
function solve(A, g) {
  const n = g.length;
  const M = A.map((row, i) => [...row, g[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = i + 1; j < n; j++) {
      const k = M[j][i] / M[i][i];
      for (let c = i; c <= n; c++) M[j][c] -= k * M[i][c];
    }
  }
  const d = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--)
    d[i] = (M[i][n] - M[i].slice(i + 1, n).reduce((a, v, j) => a + v * d[i + 1 + j], 0)) / M[i][i];
  return d;
}
/** The coefficients for a list of { u, x, go, w }. */
function logistic(rows) {
  const k = rows[0].x.length;
  let b = new Array(k).fill(0);
  for (let it = 0; it < 60; it++) {
    const g = b.map((v, i) => (i === 0 ? 0 : -v));
    const H = b.map((_, i) => b.map((__, j) => (i === j && i > 0 ? 1 : 0)));
    for (const r of rows) {
      const p = sigmoid(dot(b, r.x));
      for (let i = 0; i < k; i++) {
        if (r.x[i] === 0) continue;
        g[i] += r.w * (r.go - p) * r.x[i];
        for (let j = 0; j < k; j++) H[i][j] += r.w * p * (1 - p) * r.x[i] * r.x[j];
      }
    }
    const d = solve(H, g);
    b = b.map((v, i) => v + d[i]);
    if (Math.max(...d.map(Math.abs)) < 1e-10) break;
  }
  return b;
}
/** People's answers as one table read off the model, every cell with its error (people resampled). */
export function fitPeopleAnswers(rows, isHorse) {
  const all = [];
  for (const r of rows)
    for (const a of answersOf(r).answers)
      if (!isHorse(idKey(a.u))) all.push({ u: idKey(a.u), a, x: termsOf(a), go: a.go });
  const by = new Map();
  for (const r of all) {
    if (!by.has(r.u)) by.set(r.u, []);
    by.get(r.u).push(r);
  }
  const people = [...by.keys()].sort().map((u) => by.get(u));
  const cap = personCap(
    people.map((x) => x.length),
    ANSWER_GATES.share
  );
  if (!cap) throw new Error('too few people for a model');
  for (const x of people) for (const r of x) r.w = Math.min(x.length, cap) / x.length;
  const b = logistic(all);
  const rnd = random(12345);
  const boots = Array.from({ length: 200 }, () =>
    logistic(people.flatMap(() => people[Math.floor(rnd() * people.length)]))
  );
  const cells = {};
  for (const nc of [0, 1, 2])
    for (const kind of ['first', 'over'])
      for (const role of MODEL_ROLES)
        for (let add = 0; add <= ADD_EDGES.length; add++) {
          const x = termsOf({ nc, kind, role, add });
          const at = boots.map((c) => sigmoid(dot(c, x)));
          const m = at.reduce((p, v) => p + v, 0) / at.length;
          const mine = all.filter(
            (r) => r.a.nc === nc && r.a.kind === kind && r.a.role === role && r.a.add === add
          );
          cells[`${nc}|${kind}|${role}|${add}`] = {
            rate: sigmoid(dot(b, x)),
            measured: mine.length ? mine.reduce((p, r) => p + r.go, 0) / mine.length : 0,
            se: Math.sqrt(at.reduce((p, v) => p + (v - m) ** 2, 0) / (at.length - 1)),
            players: new Set(mine.map((r) => r.u)).size,
            events: mine.length,
          };
        }
  return { cells, answers: all.length, people: people.length, coefficients: b };
}

const random = (seed) => {
  let s = seed >>> 0;
  return () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** The range cells of one population's all ins. classes: names in the engine's order; equity(h, v): its class table. */
export function fitRanges(jams, classes, equity) {
  const at = new Map(classes.map((c, i) => [c, i]));
  const groups = new Map();
  const seen = new Set();
  for (const j of jams) {
    const id = `${j.id}|${j.u}|${j.role}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const c = at.get(j.cls);
    if (c === undefined) throw new Error(`no such hand class: ${j.cls}`);
    const own = j.role === 'open' ? [`open|${j.d}|${j.nb}`] : [];
    for (const k of [j.role, `${j.role}|${j.d}`, ...own]) {
      if (!groups.has(k)) groups.set(k, new Map());
      const g = groups.get(k);
      if (!g.has(j.u)) g.set(j.u, []);
      g.get(j.u).push(c);
    }
  }
  const cells = {};
  const thin = {};
  for (const k of [...groups.keys()].sort()) {
    const players = [...groups.get(k).keys()].sort().map((u) => groups.get(k).get(u));
    const n = players.reduce((a, x) => a + x.length, 0);
    if (n < RANGE_GATES.minJams || players.length < RANGE_GATES.minPlayers) {
      thin[k] = { jams: n, players: players.length };
      continue;
    }
    const G = players.length;
    const shares = new Float64Array(169);
    for (const x of players) for (const c of x) shares[c] += 1 / x.length / G;
    const eqOf = players.map((x) =>
      Float64Array.from(
        { length: 169 },
        (_, h) => x.reduce((a, c) => a + equity(h, c), 0) / x.length
      )
    );
    const eq = Float64Array.from({ length: 169 }, (_, h) => eqOf.reduce((a, e) => a + e[h], 0) / G);
    const rnd = random(12345);
    const s1 = new Float64Array(169);
    const s2 = new Float64Array(169);
    for (let b = 0; b < BOOTSTRAPS; b++) {
      const t = new Float64Array(169);
      for (let i = 0; i < G; i++) {
        const e = eqOf[Math.floor(rnd() * G)];
        for (let h = 0; h < 169; h++) t[h] += e[h] / G;
      }
      for (let h = 0; h < 169; h++) {
        s1[h] += t[h];
        s2[h] += t[h] * t[h];
      }
    }
    const se = s1.map((a, h) => Math.sqrt(Math.max(0, s2[h] / BOOTSTRAPS - (a / BOOTSTRAPS) ** 2)));
    cells[k] = { players: G, jams: n, known: G, shares: [...shares], eq: [...eq], se: [...se] };
  }
  return { cells, thin, jams: seen.size };
}

const ROLES = ['open', 'rejam', 'over3'];
const depthOf = (effBB) => (effBB <= 10 ? 0 : effBB <= 15 ? 1 : 2);
const behindOf = (n) => (n <= 1 ? 1 : n === 2 ? 2 : 3);

/** People's all-in raises of one nlh-shown row: cards shown at showdown and not mucked, the money in before the flop. */
export function shownAllInsOf(row) {
  let H;
  try {
    H = parseHand(row);
  } catch {
    return [];
  }
  if (!H || !H.tour || H.fmt === 'mtt-aof') return [];
  const ranOut = H.decisions.every((d) => d.street === 'preflop') && (H.board ?? []).length === 5;
  if (!ranOut) return [];
  const out = [];
  let raises = 0;
  let limps = 0;
  for (const d of H.decisions) {
    const s = H.seats.get(d.seat);
    const up = d.kind === 'raise' || d.kind === 'bet';
    if (up && d.allInAfter && raises <= 2 && !(raises === 0 && limps > 0) && !s.horse) {
      const entry = [...H.sd.values()].find((x) => x.uid === s.uid);
      const cards = H.shown.get(s.uid);
      if (cards && entry && !entry.mucked) {
        const others = d.opp.map((o) => o.stack + o.streetBet);
        const eff = Math.min(d.stack + d.streetBet, Math.max(0, ...others)) / H.bb;
        out.push({
          id: H.id,
          t: H.ts,
          u: s.uid,
          role: ROLES[raises],
          d: depthOf(eff),
          nb: raises === 0 ? behindOf(playersBehind(H, d.seat)) : null,
          cls: className(classOf(cards[0], cards[1])),
        });
      }
    }
    if (up) raises++;
    else if (d.kind === 'call' && raises === 0) limps++;
  }
  return out;
}

/** Horses' all-in raises of one nlh-tournament-first-in row (the stored class of the Horse's own hand; no person's is in it). */
export function horseAllInsOf(row) {
  const bb = Number(row.bb);
  if (row.aof || !(bb > 0) || !Array.isArray(row.n0?.seats)) return [];
  const uid = new Map((row.pl ?? []).map(([seat, u]) => [Number(seat), u]));
  const horses = new Set(row.hz ?? []);
  const cls = new Map((row.f ?? []).map((x) => [Number(x[0]), x[7]]));
  const total = new Map(row.n0.seats.map((s) => [Number(s[0]), Number(s[1]) + Number(s[2] ?? 0)]));
  const out = [];
  const folded = new Set();
  const acted = new Set();
  let level = bb;
  let raises = 0;
  let limps = 0;
  for (const [seat0, action, amount, stage, origin] of row.act ?? []) {
    if (stage !== 'p') break;
    const seat = Number(seat0);
    if (!total.has(seat) || !['fold', 'check', 'call', 'raise', 'bet', 'all_in'].includes(action))
      continue;
    if (action === 'fold') folded.add(seat);
    const to = Math.min(Number(amount) || 0, total.get(seat));
    if (['raise', 'bet', 'all_in'].includes(action) && to > level + 1e-9) {
      const u = uid.get(seat);
      if (
        to >= total.get(seat) - 1e-6 &&
        raises <= 2 &&
        !(raises === 0 && limps > 0) &&
        horses.has(u) &&
        cls.get(seat)
      ) {
        const live = [...total.keys()].filter((x) => x !== seat && !folded.has(x));
        const eff = Math.min(total.get(seat), Math.max(0, ...live.map((x) => total.get(x)))) / bb;
        out.push({
          id: row.id,
          t: Date.parse(row.ca),
          u,
          role: ROLES[raises],
          d: depthOf(eff),
          nb: raises === 0 ? behindOf(live.filter((x) => !acted.has(x)).length) : null,
          cls: cls.get(seat),
        });
      }
      raises++;
      level = to;
    } else if (raises === 0 && (action === 'call' || action === 'all_in') && origin !== 'fo')
      limps++;
    acted.add(seat);
  }
  return out;
}

const num = (x, d = 4) => String(Number(x.toFixed(d)));
const NAME = { people: 'PEOPLE', horses: 'HORSES' };
const WHO = {
  people: 'PEOPLE ONLY: no answer, all in or card of a Horse is in any cell',
  horses: 'HORSES ONLY: no answer, all in or card of a person is in any cell',
};
const head = (population, lines) =>
  `/**\n * GENERATED by scripts/ops/holdem-tournament-all-in-two-populations-fit.mjs (option\n * holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses). Do not edit by hand. ${WHO[population]}.\n${lines.map((l) => ` * ${l}`).join('\n')}\n */\n`;

export function renderAnswers(f, population, { from, to }) {
  const N = NAME[population];
  const cell = (c) =>
    `{ rate: ${num(c.rate)}, measured: ${num(c.measured)}, se: ${num(c.se)}, players: ${c.players}, events: ${c.events} }`;
  const block = (o) =>
    Object.keys(o)
      .sort()
      .map((k) => `  ${/^[a-z]+$/.test(k) ? k : `'${k}'`}: ${cell(o[k])},`)
      .join('\n');
  return `${head(population, [
    `No Limit Hold'em tournament hands (no satellite, no All-In-Or-Fold, entry closed) with a preflop all in: ${f.hands} hands,`,
    `${f.answers} first answers. rate = how often a player continues at his FIRST answer to the all in (answers the clock made left out).`,
    ...(population === 'people'
      ? [
          'Key: callers so far (0, 1, 2 = more) | first in or over a raise | role | chips to add (bucket). rate is read off ONE weighted logistic',
          'model of all answers (role, size, callers, first in or over, role by size); se: people resampled 200 times. measured, players',
          'and events are what the cell itself holds (often little): they are shown, not read.',
        ]
      : [
          'measured = the cell alone, nobody over a fifth of its weight; rate = that, pulled to its neighbour sizes with the weight of ten.',
          'Key: callers so far (0, 1, 2 = more) | first in or over a raise | role | chips to add (bucket) | stack share; then broader.',
          'Only measured cells are written (60 answers, 12 players, an error of 0.07 or less): a reader takes the next broader one HERE.',
        ]),
    "CALLED_SHARE: the all-in player's share of the pot when exactly one player called him.",
    ...(f.calledFrom ? [`CALLED_SHARE was not refitted: its cells are those of ${f.calledFrom.join(' to ')}.`] : []),
  ])}export const ALL_IN_ANSWERS_${N}_VERSION = 'holdem-tournament-all-in-answers-${population}-v2' as const;
export const ALL_IN_ANSWERS_${N}_FIT_FROM = '${from}' as const;
export const ALL_IN_ANSWERS_${N}_FIT_TO = '${to}' as const;
export const ALL_IN_ANSWERS_${N}_ADD_EDGES: readonly number[] = [${ADD_EDGES.join(', ')}];
export interface AllInAnswer${population === 'people' ? 'People' : 'Horses'}Cell {
  readonly rate: number;
  readonly measured: number;
  readonly se: number;
  readonly players: number;
  readonly events: number;
}
export const ALL_IN_ANSWERS_${N}: Readonly<Record<string, AllInAnswer${population === 'people' ? 'People' : 'Horses'}Cell>> = {
${block(f.cells)}
};
export const ALL_IN_CALLED_SHARE_${N}: Readonly<Record<string, AllInAnswer${population === 'people' ? 'People' : 'Horses'}Cell>> = {
${block(f.called)}
};
${f.calledFrom ? `export const ALL_IN_CALLED_SHARE_${N}_FIT = ['${f.calledFrom[0]}', '${f.calledFrom[1]}'] as const;\n` : ''}`;
}

export function renderRanges(f, population, { from, to }) {
  const N = NAME[population];
  const T = population === 'people' ? 'People' : 'Horses';
  const list = (a, d) => `[${a.map((x) => num(x, d)).join(', ')}]`;
  return `${head(population, [
    `Every preflop all-in raise with known cards in No Limit Hold'em tournaments (no All-In-Or-Fold): ${f.jams} all ins.`,
    population === 'people'
      ? 'Known = shown at showdown and not mucked, all the money in before the flop.'
      : "Known = the Horse's dealt cards.",
    'Key: first in (open), over one raise (rejam), over a 3-bet (over3) | effective depth (0: 10 bb or less, 1: to 15, 2: over) | for a',
    'first-in all in the players behind (1, 2, 3 = more); then role | depth; then the role. Each player once. Kept: 60 all ins by 20 players.',
    "shares[c]: the cell's all ins in hand class c (HOLDEM_CLASSES order); eq[h]: hand class h's equity against it, card removal left",
    'out; se[h]: its standard error by player bootstrap (400 resamples, seed 12345).',
  ])}export const ALL_IN_RANGES_${N}_VERSION = 'holdem-tournament-all-in-ranges-${population}-v1' as const;
export const ALL_IN_RANGES_${N}_FIT_FROM = '${from}' as const;
export const ALL_IN_RANGES_${N}_FIT_TO = '${to}' as const;
export interface AllInRange${T}Cell {
  readonly players: number;
  readonly jams: number;
  readonly known: number;
  readonly shares: readonly number[];
  readonly eq: readonly number[];
  readonly se: readonly number[];
}
// prettier-ignore
export const ALL_IN_RANGES_${N}: Readonly<Record<string, AllInRange${T}Cell>> = {
${Object.keys(f.cells)
  .sort()
  .map((k) => {
    const c = f.cells[k];
    return `  '${k}': { players: ${c.players}, jams: ${c.jams}, known: ${c.known},\n    shares: ${list(c.shares, 6)},\n    eq: ${list(c.eq, 5)},\n    se: ${list(c.se, 5)} },`;
  })
  .join('\n')}
};
`;
}

const pageRows = (dirs) =>
  dirs.flatMap((d) =>
    readdirSync(d)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .flatMap((f) => JSON.parse(readFileSync(join(d, f), 'utf8')))
  );

async function main([cmd, ...rest]) {
  const o = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i].startsWith('--') || rest[i + 1] === undefined)
      throw new Error(`incomplete: ${rest[i]}`);
    o[rest[i].slice(2)] = rest[i + 1];
  }
  if (!['people', 'horses'].includes(o.population)) throw new Error('--population people|horses');
  for (const k of ['out', 'from', 'to']) if (!o[k]) throw new Error(`--${k} is required`);
  if (cmd === 'answers') {
    const ids = JSON.parse(readFileSync(o.horses, 'utf8'));
    const horses = new Set(ids.map((r) => idKey(r.id ?? r)));
    if (horses.size < 500)
      throw new Error(`the Horse list holds ${horses.size} accounts: not the whole list`);
    const rows = o.pages.split(',').flatMap((d) => readRows(d));
    if (!rows.length) throw new Error('no rows');
    const f = fitAnswers(rows, o.population, (u) => horses.has(u));
    if (o.called) {
      if (Object.keys(f.called).length) throw new Error('--called: these pages hold the equity');
      const m = await import(pathToFileURL(resolve(o.called)).href);
      f.called = m[`ALL_IN_CALLED_SHARE_${NAME[o.population]}`];
      if (!f.called?.first || !f.called?.over) throw new Error('--called: no stored cells there');
      f.calledFrom = m[`ALL_IN_CALLED_SHARE_${NAME[o.population]}_FIT`] ?? [
        m[`ALL_IN_ANSWERS_${NAME[o.population]}_FIT_FROM`],
        m[`ALL_IN_ANSWERS_${NAME[o.population]}_FIT_TO`],
      ];
    }
    if (o.population === 'people') f.cells = fitPeopleAnswers(rows, (u) => horses.has(u)).cells;
    writeFileSync(o.out, renderAnswers(f, o.population, o));
    console.log(
      `${o.population}: ${f.hands} hands, ${f.answers} answers, ${Object.keys(f.cells).length} cells, ${Object.keys(f.thin).length} too thin`
    );
  } else if (cmd === 'ranges') {
    const E = '../../server/src/engine/';
    const { HOLDEM_CLASSES } = await import(`${E}HorseHoldemTournamentAllInCall.ts`);
    const { classVsClassEquity } = await import(`${E}HorseHoldemTournamentRaiseDefence.ts`);
    const lines = o.pages
      ? pageRows(o.pages.split(',')).flatMap(
          o.population === 'people' ? shownAllInsOf : horseAllInsOf
        )
      : null;
    const inside = (j) =>
      j.t === undefined || (j.t >= Date.parse(o.from) && j.t < Date.parse(o.to));
    const jams = (
      lines ??
      readFileSync(o.jams, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    ).filter(inside);
    const f = fitRanges(jams, HOLDEM_CLASSES, classVsClassEquity);
    writeFileSync(o.out, renderRanges(f, o.population, o));
    console.log(
      `${o.population}: ${f.jams} all ins, cells ${Object.keys(f.cells).join(' ')}; too thin ${JSON.stringify(f.thin)}`
    );
  } else throw new Error('answers | ranges');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((e) => {
    console.error(String(e?.message ?? e));
    process.exit(1);
  });

/** One number per cell for the drift read: a rate, or for a range the equity it leaves a hand of the middle (A9o). */
export function twoPopulationCells(m, part) {
  const out = {};
  for (const [name, t] of Object.entries(m)) {
    if (part === 'answers' && /^ALL_IN_(ANSWERS|CALLED_SHARE)_(PEOPLE|HORSES)$/.test(name))
      for (const [k, c] of Object.entries(t))
        if (c.events > 0)
          out[`${name.includes('CALLED') ? 'called' : 'answer'}:${k}`] = {
            value: c.rate,
            n: c.events,
          };
    if (part === 'ranges' && /^ALL_IN_RANGES_(PEOPLE|HORSES)$/.test(name))
      for (const [k, c] of Object.entries(t))
        out[`range:${k}`] = { value: c.eq.reduce((a, b) => a + b, 0) / 169, n: c.jams };
  }
  return out;
}
export function twoPopulationRecent(cells, m, part) {
  const find = (k) => {
    const cut = k.indexOf(':');
    const want = k.startsWith('called')
      ? /CALLED_SHARE/
      : part === 'ranges'
        ? /RANGES_(PEOPLE|HORSES)$/
        : /ANSWERS_(PEOPLE|HORSES)$/;
    return Object.entries(m).find(([name]) => want.test(name))?.[1]?.[k.slice(cut + 1)];
  };
  return Object.fromEntries(
    Object.entries(cells).map(([k, c]) => {
      const t = find(k);
      const se = part === 'ranges' ? t.se.reduce((a, b) => a + b, 0) / 169 : t.se;
      return [
        k,
        {
          n: c.n,
          players: t.players,
          value: c.value,
          se,
          topShare: null,
          dominated: false,
          unit: 'person',
        },
      ];
    })
  );
}
