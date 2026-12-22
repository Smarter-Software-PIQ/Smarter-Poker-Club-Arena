#!/usr/bin/env node
/**
 * THE RECENT CROWD'S RIVER FOLD BY POSITION (PLO lead-24 worker rivbluff24, 2026-12-22). Feeds
 * server/src/engine/HorseHoldemPeopleRiverFoldRecentTables.json (HorseHoldemPeopleRiverFoldRecent.ts), read by the
 * default-off holdemRiverBluffFoldIsPricedByPosition.
 *
 *   fit --in <hands.ndjson[.gz]> --out <tables.json> --version <label>
 *
 * WHY. The live table (HorseHoldemPeopleRiverFoldTables.json) counts ANSWERS of Oct 1 - Nov 26 and has no position. In
 * the week of Dec 15-21 it priced 50% folds to a river first bet from out of position and people folded 30%: 36 of the
 * 42 people answering had never answered a river bet before that week.
 *
 * WHAT. The same answers as the live fit (riverAnswerOf: a PERSON's first answer to the first wager of a heads-up NLH
 * cash river; public actions only), on a ROLLING window (14 days before the fit), read as a ratio to what the live table
 * expects of the same bets, by the BETTOR's position, then position and line, EVERY PERSON COUNTED ONCE:
 *     actual   = mean over people of his own fold share in the cell
 *     expected = mean over people of the mean fold the live table times the parent's ratio gives the bets he answered
 *     rho      = parent x (people x actual + k x expected) / (people x expected + k x expected),  k = 10
 * MIX-OF-PEOPLE TEST (mixTest): the cell is read only with 10 or more people, nobody above 0.30 of its answers, and
 * actual - expected beyond one standard error (each person one unit) on the same side with everybody and without the
 * most frequent person. Otherwise its rho is its parent's: position and line -> position -> 1 (the live table alone).
 */
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { riverAnswerOf, sizeOf } from './holdem-people-river-fold-fit.mjs';

export const RECENT_MIN_PEOPLE = 10;
export const RECENT_MAX_SHARE = 0.3;
export const RECENT_PRIOR_PEOPLE = 10;
export const RECENT_LINES = ['agg', 'chk', 'vsAgg'];
const WAGER = new Set(['bet', 'raise', 'all_in']);
const round = (x, d = 6) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

/** 'ip' when the other player had already checked the street to the bettor of its first wager, else 'oop'. */
export function bettorPositionOf(h, street) {
  const acts = (h?.ac ?? []).filter((a) => a[1] === street);
  const i = acts.findIndex((a) => WAGER.has(a[2]));
  if (i < 0) return null;
  return acts.slice(0, i).some((a) => a[0] !== acts[i][0] && a[2] === 'check') ? 'ip' : 'oop';
}

/** The live module's people multiplier of a line and a size (its arithmetic; pinned equal by the option's law). */
export function liveMultiplierOf(table, street, line, ratio, k) {
  const shrink = (c, parent) => {
    if (!c || !(c.n > 0) || !(c.eq > 0)) return parent;
    const g = c.eq / c.n;
    return (Math.min(c.fold, c.n) + k * g * parent) / (c.eq + k * g);
  };
  const size = sizeOf(ratio);
  const all = table.cells[`${street}|all|${size}`];
  if (!all) return 1;
  return shrink(table.cells[`${street}|${line}|${size}`], shrink(all, 1));
}

/** One person one unit: { people, answers, topShare, actual, expected, diff, se, diffNoTop, seNoTop }. */
export function crowdOf(answers) {
  const by = new Map();
  for (const a of answers) {
    const u = by.get(a.user) ?? { n: 0, fold: 0, exp: 0 };
    u.n += 1;
    u.fold += a.fold;
    u.exp += a.expected;
    by.set(a.user, u);
  }
  const stat = (rows) => {
    const n = rows.length;
    if (!n) return { actual: null, expected: null, diff: null, se: null };
    const actual = rows.reduce((s, u) => s + u.fold / u.n, 0) / n;
    const expected = rows.reduce((s, u) => s + u.exp / u.n, 0) / n;
    const diff = actual - expected;
    const v = rows.reduce((s, u) => s + (u.fold / u.n - u.exp / u.n - diff) ** 2, 0);
    return { actual, expected, diff, se: n > 1 ? Math.sqrt(v / (n - 1) / n) : null };
  };
  const rows = [...by.entries()].sort(([x, a], [y, b]) => b.n - a.n || (x < y ? -1 : 1));
  const all = stat(rows.map(([, u]) => u));
  const rest = stat(rows.slice(1).map(([, u]) => u));
  return {
    people: rows.length,
    answers: answers.length,
    topShare: answers.length ? rows[0][1].n / answers.length : null,
    ...all,
    diffNoTop: rest.diff,
    seNoTop: rest.se,
  };
}

/** The stated mix-of-people test: may this cell move the price? */
export function mixTest(c) {
  return (
    !!c &&
    c.people >= RECENT_MIN_PEOPLE &&
    c.topShare <= RECENT_MAX_SHARE &&
    c.se !== null &&
    c.seNoTop !== null &&
    Math.abs(c.diff) > c.se &&
    Math.abs(c.diffNoTop) > c.seNoTop &&
    c.diff * c.diffNoTop > 0
  );
}

/** Every cell of the recent table from the window's answers [{ user, position, line, ratio, eq, fold }]. */
export function recentCells(answers, multiplierOf) {
  const cells = {};
  const one = (key, rows, parent) => {
    const c = crowdOf(
      rows.map((a) => ({
        user: a.user,
        fold: a.fold,
        expected: Math.max(0.01, Math.min(0.95, multiplierOf(a.line, a.ratio) * a.eq * parent)),
      }))
    );
    const read = mixTest(c);
    const k = RECENT_PRIOR_PEOPLE;
    const rho = read
      ? (parent * (c.people * c.actual + k * c.expected)) / ((c.people + k) * c.expected)
      : parent;
    cells[key] = {
      people: c.people,
      answers: c.answers,
      topShare: round(c.topShare),
      actual: round(c.actual),
      expected: round(c.expected),
      diff: round(c.diff),
      se: round(c.se),
      diffNoTop: round(c.diffNoTop),
      seNoTop: round(c.seNoTop),
      read,
      rho: round(rho),
    };
    return rho;
  };
  for (const position of ['ip', 'oop']) {
    const rows = answers.filter((a) => a.position === position);
    const parent = one(`river|${position}`, rows, 1);
    for (const line of RECENT_LINES)
      one(
        `river|${position}|${line}`,
        rows.filter((a) => a.line === line),
        parent
      );
  }
  return cells;
}

/** Upper tail of a chi-square: the p of "the groups share one mean". */
export function sameMean(groups) {
  const w = groups.map((g) => 1 / g.se ** 2);
  const total = w.reduce((a, b) => a + b, 0);
  const mu = groups.reduce((a, g, i) => a + w[i] * g.mean, 0) / total;
  const chi2 = groups.reduce((a, g, i) => a + w[i] * (g.mean - mu) ** 2, 0);
  const x = chi2 / 2;
  const a = (groups.length - 1) / 2;
  if (!(x > 0)) return { chi2, p: 1 };
  if (x > 500) return { chi2, p: 0 };
  let g = Number.isInteger(a) ? 1 : Math.sqrt(Math.PI);
  for (let k = Number.isInteger(a) ? 1 : 0.5; k <= a; k++) g *= k;
  let term = Math.exp(-x) * (x ** a / g);
  let sum = term;
  for (let i = 1; i < 2000 && term > 1e-14 * sum; i++) {
    term *= x / (a + i);
    sum += term;
  }
  return { chi2, p: Math.max(0, 1 - sum) };
}

/**
 * What the table pools and what it keeps apart, each with its test (aFittedShadeDeclaresWhatItPools.law.test.ts). One
 * ratio serves every bet size: what is left of the folds after the whole read must be the same at every size. Position
 * is kept apart where a checked turn came first, and the line where the bettor is out of position: there the folds
 * against the live table alone must differ. A size with fewer than two people has no error and is not a group.
 */
export function poolsOf(answers, multiplierOf, cells) {
  const expect = (a, ratio) =>
    Math.max(0.01, Math.min(0.95, multiplierOf(a.line, a.ratio) * a.eq * ratio));
  const group = (name, rows, ratioOf) => {
    const c = crowdOf(
      rows.map((a) => ({ user: a.user, fold: a.fold, expected: expect(a, ratioOf(a)) }))
    );
    return { name, n: c.answers, people: c.people, mean: round(c.diff), se: round(c.se) };
  };
  const pool = (what, unit, groups, pooled) => {
    const kept = groups.filter((g) => g.se > 0);
    const t = sameMean(kept);
    return {
      what,
      unit,
      groups: kept,
      chi2: round(t.chi2, 2),
      df: kept.length - 1,
      p: round(t.p, 4),
      pooled,
    };
  };
  const read = (a) => cells[`river|${a.position}|${a.line}`].rho;
  const live = () => 1;
  const after = (position, line) =>
    answers.filter((a) => a.position === position && a.line === line);
  const FROM_LIVE = 'fold share minus what the live table alone expects, each person once';
  return [
    pool(
      'size of the bet, share of the pot',
      'fold share minus what the table expects, each person once',
      ['a<40', 'b40-70', 'c70-110', 'd>110'].map((size) =>
        group(
          size.slice(1),
          answers.filter((a) => sizeOf(a.ratio) === size),
          read
        )
      ),
      true
    ),
    pool(
      "the bettor's position after a checked turn",
      FROM_LIVE,
      [
        group('in position', after('ip', 'chk'), live),
        group('out of position', after('oop', 'chk'), live),
      ],
      false
    ),
    pool(
      'line of the bettor out of position',
      FROM_LIVE,
      [
        group('bet the turn', after('oop', 'agg'), live),
        group('turn checked', after('oop', 'chk'), live),
      ],
      false
    ),
  ];
}

/** The cash answer of one pulled hand with its position, or null (a Horse's answer is never one). */
export function recentAnswerOf(h) {
  if (!h || h.t) return null;
  const a = riverAnswerOf(h);
  if (!a || a.horse) return null;
  return { ...a, position: bettorPositionOf(h, 'river') };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv[0] !== 'fit' || !arg('in') || !arg('out')) {
    console.error('usage: fit --in <ndjson[.gz]> --out <json> --version <label>');
    process.exit(64);
  }
  const live = JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL('../../server/src/engine/HorseHoldemPeopleRiverFoldTables.json', import.meta.url)
      ),
      'utf8'
    )
  );
  const file = arg('in');
  const input = file.endsWith('.gz')
    ? createReadStream(file).pipe(createGunzip())
    : createReadStream(file);
  const answers = [];
  let read = 0;
  let from = null;
  let to = null;
  for await (const line of createInterface({ input })) {
    if (!line.trim()) continue;
    const h = JSON.parse(line);
    read++;
    const a = recentAnswerOf(h);
    if (!a) continue;
    answers.push(a);
    const t = String(h.ca);
    if (!from || t < from) from = t;
    if (!to || t > to) to = t;
  }
  const multiplier = (line, ratio) =>
    liveMultiplierOf(live, 'river', line, ratio, live.priorStrength['pooled|bg'].k);
  const cells = recentCells(answers, multiplier);
  const out = {
    version: arg('version') ?? 'v1',
    note: "The recent crowd's folds to the first wager of a heads-up NLH cash river against what the live table expects of the same bets, by the bettor's position, then position and line; people only (an answer by a Horse is never counted), each person counted once; read = the mix-of-people test passed, rho = the ratio read (else the parent's). scripts/ops/holdem-people-river-fold-recent-fit.mjs.",
    source: { from, to, handsRead: read, answersUsed: answers.length, liveTable: live.version },
    rule: {
      minPeople: RECENT_MIN_PEOPLE,
      maxShare: RECENT_MAX_SHARE,
      priorPeople: RECENT_PRIOR_PEOPLE,
      standardErrors: 1,
    },
    cells,
    pools: poolsOf(answers, multiplier, cells),
  };
  writeFileSync(arg('out'), JSON.stringify(out, null, 2) + '\n');
  console.log(JSON.stringify({ read, answers: answers.length, from, to }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
