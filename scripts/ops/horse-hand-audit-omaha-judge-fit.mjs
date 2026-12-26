#!/usr/bin/env node
/**
 * Measures the price the PLO hand audit judges with (horse-hand-audit-omaha-lib/judge.mjs) and then judges that price.
 *
 *   fit    --in <rows.json[.gz],...> --out <tables.json> --version <label>
 *          ranges, callers, equity lines and what a hand gets back of a pot, from decisions where every live player is a
 *          Horse with known dealt cards. No person's cards are read, shown or not.
 *   judge  --in <rows.json[.gz],...> --tables <tables.json> [--write]
 *          every postflop action really taken, priced as the audit prices it, against what it earned (luck of an all-in
 *          removed), cell by cell with horse-calibration-lib.mjs. The hands must be LATER than the last hand of the fit:
 *          earlier ones are refused. --write stores the outcomes in the tables: the audit gives no verdict elsewhere.
 *
 * Rows: horse-hand-audit-omaha.mjs --horse-own-cards --all --save-json <file> (read-only). Nothing here queries.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { parseHand } from './horse-hand-audit-omaha-lib/hand.mjs';
import { gradeDecision } from './horse-hand-audit-omaha-lib/grade.mjs';
import { allInAdjust } from './horse-hand-audit-omaha-lib/results.mjs';
import { measurePopulation } from './horse-hand-audit-omaha-lib/pop.mjs';
import {
  holdingPool,
  rangeEquity,
  rng,
  strengthVsPool,
} from './horse-hand-audit-omaha-lib/omaha.mjs';
import {
  JUDGE_STREETS,
  RAKE_DEFAULT,
  backFrom,
  calibrationCell,
  callerKeys,
  depthOf,
  foldKeys,
  equityCalled,
  equityNow,
  finest,
  makeRanges,
  mayJudge,
  measureRake,
  priceDecision,
  rakeOf,
  rangeKeys,
  reach,
  realiseKeys,
  target,
  viewOf,
} from './horse-hand-audit-omaha-lib/judge.mjs';
import { judgeCalibration } from './horse-calibration-lib.mjs';

export const BIN_EDGES = [0, 0.003, 0.01, 0.03, 0.07, 0.13, 0.2, 0.35, 0.55, 1];
/** Decisions of the coarser cell behind a cell's own. */
export const SHRINK_RANGE = 30;
export const SHRINK_REALISE = 300;
export const FIT_OPTS = Object.freeze({ M: 300, N: 300 });

export const timeOf = (h) =>
  Date.parse(
    String(h.t)
      .replace(' ', 'T')
      .replace(/\+00(:00)?$/, 'Z')
  );
/** The action the audit prices: a raise over opponents who are all already all in is a call. */
export function takenOf(d, v) {
  if (d.act === 'fold' || d.act === 'check') return { a: d.act };
  const wager = d.isRaise && v.opps.some((o) => o.stack > 1e-9);
  if (!wager) return { a: 'call' };
  return { a: d.toCall > 0 ? 'raise' : 'bet', add: null };
}

/**
 * Known ground: one row per postflop decision of a Horse whose own cards are known. `cards` = the cards of the live
 * opponents when each is a Horse with known cards, else null (then only the price of the action can be judged).
 */
export function groundOf(hands) {
  const out = [];
  for (const h of hands) {
    if (h.bomb || h.rit || h.board.length < 3) continue;
    const horses = new Map([...h.shown, ...(h.own ?? [])].filter(([u]) => h.byUid.get(u)?.isHorse));
    const adj = allInAdjust({ ...h, shown: new Map([...h.shown, ...horses]) });
    for (let di = 0; di < h.decisions.length; di++) {
      const d = h.decisions[di];
      const p = h.byUid.get(d.u);
      if (!JUDGE_STREETS.includes(d.street) || d.origin === 'forced' || !p?.isHorse) continue;
      const hero = horses.get(d.u);
      const v = hero ? viewOf(h, di, hero) : null;
      if (!v || v.board.length < { flop: 3, turn: 4, river: 5 }[d.street]) continue;
      const taken = takenOf(d, v);
      if (taken.add === null) taken.add = (d.amt - d.myCom) / h.bb;
      const uids = d.liveUids.filter((u) => u !== d.u);
      const known = uids.every((u) => horses.has(u));
      let goOn = null;
      if (taken.add) {
        goOn = [];
        const seen = new Set();
        for (let j = di + 1; j < h.decisions.length; j++) {
          const e = h.decisions[j];
          if (e.street !== d.street || e.u === d.u || seen.has(e.u)) break;
          seen.add(e.u);
          if (e.act !== 'fold') goOn.push(uids.indexOf(e.u));
        }
        v.opps.forEach((o, i) => o.stack <= 1e-9 && !goOn.includes(i) && goOn.push(i));
      }
      const people = uids.filter((u) => !h.byUid.get(u)?.isHorse);
      out.push({
        id: h.id,
        at: timeOf(h),
        bb: h.bb,
        // whose play the price has to be right about: the person in the pot, else the opponent faced
        who: people[0] ?? (uids.includes(d.facing) ? d.facing : uids[0]),
        v,
        taken,
        cards: known ? uids.map((u) => horses.get(u)) : null,
        goOn,
        real: (p.won - (p.inv - d.totalInBefore) - (adj ? (adj.luck.get(d.u) ?? 0) : 0)) / h.bb,
        seed: 1000 + di * 7919 + h.id.charCodeAt(0) * 131 + h.id.charCodeAt(1),
      });
    }
  }
  return out;
}

const binOf = (p) => {
  for (let b = 0; b < BIN_EDGES.length - 1; b++) if (p < BIN_EDGES[b + 1]) return b;
  return BIN_EDGES.length - 2;
};
/** counts by key chain -> histograms, each cell shrunk toward the one before it */
function shrunk(counts, k) {
  const out = {};
  const keys = [...counts.keys()].sort(
    (a, b) => a.split('|').length - b.split('|').length || (a < b ? -1 : 1)
  );
  for (const key of keys) {
    const { c, parent } = counts.get(key);
    const n = c.reduce((a, b) => a + b, 0);
    const prior = parent ? out[parent].hist : c.map(() => 1 / c.length);
    out[key] = { hist: c.map((x, i) => (x + k * prior[i]) / (n + k)), n };
  }
  return out;
}
const count = (counts, keys, bin) =>
  keys.forEach((key, i) => {
    let x = counts.get(key);
    if (!x)
      counts.set(
        key,
        (x = { c: new Array(BIN_EDGES.length - 1).fill(0), parent: keys[i - 1] ?? null })
      );
    x.c[bin]++;
  });
/**
 * Real share = 1 / (1 + exp(-(a + b logit(p) + c log(pot / 20)))), decisions weighted by their pot (the chips the price
 * has to be right about), pulled toward "the range equity is right" (0, 1, 0) by EQUITY_PRIOR decisions.
 */
export const EQUITY_PRIOR = 20;
export function logitLine(rows, prior = EQUITY_PRIOR, { slope = null } = {}) {
  const at = [0, slope ?? 1, 0];
  const mean = rows.reduce((s, r) => s + r.pot, 0) / rows.length;
  const xs = rows.map((r) => {
    const p = Math.min(0.995, Math.max(0.005, r.x));
    return [1, Math.log(p / (1 - p)), Math.log(Math.max(r.pot, 1) / 20)];
  });
  const l = at.slice();
  for (let it = 0; it < 50; it++) {
    const g = at.map((a, i) => prior * 0.25 * (a - l[i]));
    const h = at.map((_, i) => at.map((__, j) => (i === j ? prior * 0.25 : 0)));
    rows.forEach((r, n) => {
      const x = xs[n];
      const m = 1 / (1 + Math.exp(-(l[0] * x[0] + l[1] * x[1] + l[2] * x[2])));
      const w = r.pot / mean;
      for (let i = 0; i < 3; i++) {
        g[i] += w * (r.y - m) * x[i];
        for (let j = 0; j < 3; j++) h[i][j] += w * m * (1 - m) * x[i] * x[j];
      }
    });
    if (slope !== null) {
      // the slope is given, not fitted: only the level and the pot term move
      g[1] = 0;
      for (let i = 0; i < 3; i++) h[1][i] = h[i][1] = i === 1 ? 1 : 0;
    }
    const d = solve3(h, g);
    for (let i = 0; i < 3; i++) l[i] += Math.max(-2, Math.min(2, d[i]));
    if (Math.abs(d[0]) + Math.abs(d[1]) + Math.abs(d[2]) < 1e-8) break;
  }
  return l;
}
function solve3(h, g) {
  const m = h.map((row, i) => [...row, g[i]]);
  for (let i = 0; i < 3; i++) {
    for (let j = i + 1; j < 3; j++) {
      const f = m[j][i] / m[i][i];
      for (let k = i; k < 4; k++) m[j][k] -= f * m[i][k];
    }
  }
  const x = [0, 0, 0];
  for (let i = 2; i >= 0; i--) {
    let t = m[i][3];
    for (let k = i + 1; k < 3; k++) t -= m[i][k] * x[k];
    x[i] = t / m[i][i];
  }
  return x;
}
/**
 * Share of the pot got back = a + b x equity + c x equity^2 (weights: the root of the pot). A cell is pulled toward its parent's
 * curve by k decisions spread like the parent's own, so a handful of hands cannot bend it.
 */
export function realiseCurves(rows, k, root = [0, 1, 0]) {
  const cells = new Map();
  for (const r of rows)
    r.keys.forEach((key, i) => {
      if (!cells.has(key)) cells.set(key, { rows: [], parent: r.keys[i - 1] ?? null });
      cells.get(key).rows.push(r);
    });
  const out = {};
  const spread = {};
  const keys = [...cells.keys()].sort(
    (a, b) => a.split('|').length - b.split('|').length || (a < b ? -1 : 1)
  );
  for (const key of keys) {
    const { rows: rs, parent } = cells.get(key);
    const p = parent ? out[parent] : root;
    const mean = rs.reduce((s, r) => s + r.q, 0) / rs.length;
    const h = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? 1e-3 : 0)));
    const g = [0, 0, 0];
    for (const r of rs) {
      const x = [1, r.eq, r.eq * r.eq];
      const y = r.back / r.q - p[0] - p[1] * x[1] - p[2] * x[2];
      // the share a pot pays back is as noisy in a big pot as in a small one: the root keeps a few giants from being the curve
      const w = Math.sqrt(r.q / mean);
      for (let i = 0; i < 3; i++) {
        g[i] += w * y * x[i];
        for (let j = 0; j < 3; j++) h[i][j] += w * x[i] * x[j];
      }
    }
    spread[key] = h.map((row) => row.map((v) => v / rs.length));
    const pull = spread[parent ?? key];
    const d = solve3(
      h.map((row, i) => row.map((v, j) => v + k * pull[i][j])),
      g
    );
    out[key] = [...p.slice(0, 3).map((v, i) => v + d[i]), rs.length];
  }
  return out;
}

/** share of a Horse's wagers everybody folded to; a cell shrunk toward the one before it, the first toward a third */
function foldShares(cells, k) {
  const out = {};
  const by = (a, b) => a.split('|').length - b.split('|').length || (a < b ? -1 : 1);
  for (const key of [...cells.keys()].sort(by)) {
    const { n, k: folded, parent } = cells.get(key);
    out[key] = { p: (folded + k * (parent ? out[parent].p : 1 / 3)) / (n + k), n };
  }
  return out;
}
/** Decisions of the Horses' line behind a people's line. */
export const PEOPLE_PRIOR = 50;
/**
 * What a person in the pot changes, from results alone: each action a Horse took against people, priced as against Horses,
 * beside what it got back. No person's cards are read.
 */
export function fitPeople(ground, tables, rakes, opts) {
  const over = new Map();
  const later = [];
  for (const g of ground) {
    if (g.v.rt !== 'p' || g.taken.a === 'fold' || (g.goOn && !g.goOn.length)) continue;
    const role = g.taken.a;
    const r = reach(g.v, role, g.taken.add ?? 0);
    const ranges = makeRanges(g.v, { ...opts, seed: g.seed });
    const eq = g.goOn
      ? equityCalled(g.v, role, r.paid, ranges, tables)
      : equityNow(g.v, ranges, tables);
    if (eq === null) continue;
    const back = g.real + r.paid;
    if (r.over) {
      const key = `${g.v.street}|${role}`;
      if (!over.has(key)) over.set(key, []);
      const won = back / (r.q - rakeOf(r.q, rakes.get(g.bb) ?? RAKE_DEFAULT));
      over.get(key).push({ x: eq, y: Math.min(1, Math.max(0, won)), pot: r.q });
    } else {
      const l = finest(tables.realise, realiseKeys(g.v, role, depthOf(r.behind, r.q)));
      const horses = (l[0] + l[1] * eq + l[2] * eq * eq) * r.q;
      later.push({
        keys: realiseKeys(g.v, role, '-').slice(0, 2),
        q: r.q,
        back: back - horses,
        eq,
      });
    }
  }
  // A person shifts the odds (he bets weaker or stronger hands than a Horse does); he does not make a sure hand unsure.
  // So the slope stays 1 and only the level and the pot term are fitted: a free slope came out 0.36 on river calls and
  // priced a royal flush at 0.83 of the pot.
  for (const [key, rows] of over)
    tables.people.equity[key] = logitLine(rows, PEOPLE_PRIOR, { slope: 1 });
  tables.people.realise = realiseCurves(later, SHRINK_REALISE, [0, 0, 0]);
  return tables;
}

export function fitJudge(ground, { version, rakes = new Map(), opts = FIT_OPTS, log = () => {} }) {
  // the cards of a hand are read only where every live player is a Horse
  const known = ground.filter((g) => g.cards && g.v.rt === 'h');
  const nRange = new Map();
  const nCaller = new Map();
  const nFold = new Map();
  for (const g of ground)
    if (g.goOn) {
      const keys = foldKeys(g.v, g.taken.a, g.taken.add / Math.max(g.v.pot, 1e-9));
      keys.forEach((key, i) => {
        const x = nFold.get(key) ?? { n: 0, k: 0, parent: keys[i - 1] ?? null };
        x.n++;
        if (!g.goOn.length) x.k++;
        nFold.set(key, x);
      });
    }
  for (const g of known) {
    const r = rng(g.seed);
    const pool = holdingPool([...g.v.hero, ...g.v.board], g.v.hero.length, 500, r);
    const s = g.cards.map((c) => strengthVsPool(c, pool, g.v.board));
    g.v.opps.forEach((o, i) => count(nRange, rangeKeys(g.v, o.state), binOf(s[i])));
    for (const i of g.goOn ?? [])
      count(
        nCaller,
        callerKeys(g.v, g.taken.a, g.taken.add / Math.max(g.v.pot, 1e-9), g.v.opps[i].state),
        binOf(s[i])
      );
    const river = g.v.board.length === 5;
    const eqOf = (cards) =>
      rangeEquity(
        g.v.hero,
        g.v.board,
        cards.map((c) => ({ known: c })),
        [g.v.hero],
        river ? 1 : 200,
        r
      )?.eq ?? null;
    g.eqNow = eqOf(g.cards);
    g.eqGoOn = g.goOn?.length ? eqOf(g.goOn.map((i) => g.cards[i])) : null;
  }
  const tables = {
    version,
    // a game is judged by its own tables only: PLO6 has none here, so it gets no postflop verdict
    games: [...new Set(known.map((g) => g.v.gv))].sort(),
    binEdges: BIN_EDGES,
    shrink: { range: SHRINK_RANGE, realise: SHRINK_REALISE },
    fit: {
      hands: new Set(known.map((g) => g.id)).size,
      decisions: known.length,
      from: new Date(known.reduce((m, g) => Math.min(m, g.at), Infinity)).toISOString(),
      to: new Date(known.reduce((m, g) => Math.max(m, g.at), 0)).toISOString(),
    },
    ranges: shrunk(nRange, SHRINK_RANGE),
    caller: shrunk(nCaller, SHRINK_RANGE),
    folds: foldShares(nFold, SHRINK_RANGE),
    equity: {},
    realise: {},
    people: { equity: {}, realise: {} },
    calibrated: {},
    judges: false,
    // the audit's own preflop price, judged beside it (nothing of it is fitted)
    preflop: { calibrated: {} },
  };
  log(`ranges ${nRange.size} cells, callers ${nCaller.size}`);
  const lines = new Map();
  const put = (key, x, y, pot) => {
    if (x === null || y === null) return;
    if (!lines.has(key)) lines.set(key, []);
    lines.get(key).push({ x, y, pot });
  };
  for (const g of known) {
    const ranges = makeRanges(g.v, { ...opts, seed: g.seed });
    g.raw = equityNow(g.v, ranges, tables);
    put(`${g.v.street}|${g.v.toCall > 0 ? 'facing' : 'free'}`, g.raw, g.eqNow, g.v.pot + g.v.C);
    if (g.eqGoOn !== null) {
      g.rawC = equityCalled(g.v, g.taken.a, g.taken.add, ranges, tables);
      put(`${g.v.street}|${g.taken.a}`, g.rawC, g.eqGoOn, g.v.pot + g.v.C);
    }
  }
  for (const [key, rows] of lines) tables.equity[key] = logitLine(rows);
  log('equity lines done');
  const back = [];
  for (const g of known) {
    if (g.taken.a === 'fold' || (g.goOn && !g.goOn.length)) continue;
    const role = g.taken.a;
    const r = reach(g.v, role, g.taken.add ?? 0);
    if (r.over) continue;
    // what a hand gets back is read against the equity it REALLY had; the range's own error is in the equity line
    const eq = g.goOn ? g.eqGoOn : g.eqNow;
    if (eq === null) continue;
    back.push({
      keys: realiseKeys(g.v, role, depthOf(r.behind, r.q)),
      q: r.q,
      back: g.real + r.paid,
      eq,
    });
  }
  tables.realise = realiseCurves(back, SHRINK_REALISE);
  fitPeople(ground, tables, rakes, opts);
  return tables;
}

/** Each action really taken: its price by the audit's own function, and what it earned. */
export function priceGround(ground, tables, rakes, opts = FIT_OPTS) {
  const out = [];
  for (const g of ground) {
    if (g.taken.a === 'fold') continue;
    const p = priceDecision(g.v, tables, {
      taken: g.taken,
      rake: rakes.get(g.bb) ?? RAKE_DEFAULT,
      ...opts,
      seed: g.seed,
    });
    if (!p?.taken) continue;
    out.push({
      g,
      eq: p.eq,
      pred: p.taken.ev,
      cell: calibrationCell(g.v, p.taken),
      pot: g.v.pot + g.v.C,
    });
  }
  return out;
}
/**
 * The audit's own preflop price (grade.mjs: a range width and an assumed realisation, nothing of it fitted) on every
 * preflop action a Horse with known cards took. Only for hands pulled whole: a pull of flops alone would leave out the
 * pots won before the flop and call every raise a loser.
 */
export function pricePreflop(hands, tables, pop, opts = FIT_OPTS) {
  const out = [];
  for (const h of hands) {
    if (h.bomb || h.rit) continue;
    const cards = new Map([...h.shown, ...(h.own ?? [])]);
    const adj = allInAdjust({ ...h, shown: cards });
    h.decisions.forEach((d, di) => {
      const p = h.byUid.get(d.u);
      if (d.street !== 'preflop' || d.act === 'fold' || d.origin === 'forced') return;
      if (!p?.isHorse || !cards.has(d.u)) return;
      const only = { ...h, shown: new Map([[d.u, cards.get(d.u)]]) };
      const g = gradeDecision(only, di, tables, pop, { ...opts, twoStreet: false }, false);
      if (!g) return;
      const uids = d.liveUids.filter((u) => u !== d.u);
      const person = uids.find((u) => !h.byUid.get(u)?.isHorse);
      const field = { rt: person ? 'p' : 'h', street: 'preflop' };
      out.push({
        g: {
          id: h.id,
          who: person ?? (uids.includes(d.facing) ? d.facing : uids[0]),
          seed: di,
          real: (p.won - (p.inv - d.totalInBefore) - (adj ? (adj.luck.get(d.u) ?? 0) : 0)) / h.bb,
        },
        pred: g.evTaken,
        cell: calibrationCell(field, { a: g.taken }),
        pot: (d.pot + Math.min(d.toCall, d.stackLeft)) / h.bb,
      });
    });
  }
  return out;
}
/**
 * Nobody may be over half of a cell. Where one person is, that person's decisions are thinned (in the order of a hash of the
 * hand, so not by anything they earned) until they are half; the others all stay.
 */
export function capTop(xs) {
  const n = new Map();
  for (const x of xs) n.set(x.g.who, (n.get(x.g.who) ?? 0) + 1);
  const [who, k] = [...n].reduce((a, b) => (b[1] > a[1] ? b : a), [null, 0]);
  const rest = xs.length - k;
  if (k <= rest) return xs;
  const h = (x) => createHash('sha256').update(`${x.g.id}|${x.g.seed}`).digest('hex');
  const mine = xs.filter((x) => x.g.who === who).map((x) => [h(x), x]);
  mine.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const keep = new Set(mine.slice(0, rest).map((m) => m[1]));
  return xs.filter((x) => x.g.who !== who || keep.has(x));
}
/** Judge every cell. The estimate's own information = its price beyond the cell's average price of a pot. */
export function judgeCells(priced) {
  const by = new Map();
  for (const x of priced) {
    if (!by.has(x.cell)) by.set(x.cell, []);
    by.get(x.cell).push(x);
  }
  const out = {};
  for (const [cell, all] of [...by].sort()) {
    const xs = capTop(all);
    const mean = xs.reduce((s, x) => s + x.pred, 0) / xs.reduce((s, x) => s + x.pot, 0);
    out[cell] = judgeCalibration(
      xs.map((x) => ({
        id: x.g.id,
        who: x.g.who,
        pot: x.pot,
        pred: x.pred,
        real: x.g.real,
        info: x.pred - mean * x.pot,
        base: 0,
      }))
    );
  }
  return out;
}

export function readHands(files) {
  const seen = new Set();
  const out = [];
  for (const f of files) {
    const b = readFileSync(f);
    for (const r of JSON.parse(f.endsWith('.gz') ? gunzipSync(b) : b)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(parseHand(r));
    }
  }
  return out;
}
const arg = (argv, k) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
export function runCli(argv, { log = console.log } = {}) {
  const cmd = argv[0];
  const files = (arg(argv, 'in') ?? '').split(',').filter(Boolean);
  if (!['fit', 'judge'].includes(cmd) || !files.length) {
    log(
      'usage: fit --in <rows,...> --out <tables.json> --version <label> | judge --in <rows,...> --tables <tables.json> [--write]'
    );
    return 64;
  }
  const hands = readHands(files);
  if (cmd === 'fit') {
    const t = fitJudge(groundOf(hands), {
      version: arg(argv, 'version') ?? 'unnamed',
      rakes: measureRake(hands),
      log,
    });
    writeFileSync(
      arg(argv, 'out'),
      `${JSON.stringify(t, (k, x) => (typeof x === 'number' ? +x.toFixed(5) : x))}\n`
    );
    log(JSON.stringify(t.fit));
    return 0;
  }
  const path = arg(argv, 'tables');
  const tables = JSON.parse(readFileSync(path, 'utf8'));
  const after = Date.parse(tables.fit.to);
  const early = hands.filter((h) => !(timeOf(h) > after)).length;
  if (early) {
    log(
      `refused: ${early} of ${hands.length} hands are not later than the fit's last hand (${tables.fit.to})`
    );
    return 65;
  }
  const cells = judgeCells(priceGround(groundOf(hands), tables, measureRake(hands)));
  for (const [c, x] of Object.entries(cells))
    log(`${c.padEnd(22)} ${x.outcome.padEnd(15)} n ${x.n}  ${x.why}`);
  if (argv.includes('--write')) {
    tables.calibrated = { ...tables.calibrated, ...cells };
    tables.judges = mayJudge(tables.calibrated);
    writeFileSync(
      path,
      `${JSON.stringify(tables, (k, x) => (typeof x === 'number' && !Number.isInteger(x) ? +x.toFixed(5) : x))}\n`
    );
  }
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = runCli(process.argv.slice(2));
