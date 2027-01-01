#!/usr/bin/env node
/**
 * Is the Hold'em hand audit's price right? Every action a Horse took, priced as the audit prices it, against what it earned
 * from there to the end of the hand (all-in luck removed), cell by cell with horse-calibration-lib.mjs. Nothing is fitted.
 *
 *   node horse-hand-audit-holdem-judge.mjs --in <rows.json[.gz],...> [--max-hands <n>] [--out <horse-hand-audit-holdem-judge.json>]
 *
 * Rows: whole hands as buildHandsSql returns them, with the Horses' own cards (--horse-own-cards). Nothing here queries.
 * The audit gives a verdict, a cost or a node's chips from calibrated cells only.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { exactEquity, preflopMatrix } from './horse-hand-audit-holdem-eval.mjs';
import { measurePeople } from './horse-hand-audit-holdem-curves.mjs';
import {
  REALISATION,
  allInLuck,
  fieldOf,
  fmtClass,
  gradeExactHand,
  judgeCell,
  lineOf,
  makeModel,
  mayJudgeFormat,
  measureBluffShares,
  measureFrequencies,
  measureStakeRake,
  parseHand,
  posGroup,
} from './horse-hand-audit-holdem-lib.mjs';
import { capTop } from './horse-hand-audit-omaha-judge-fit.mjs';
import { judgeCalibration } from './horse-calibration-lib.mjs';

/** A cell never reads more decisions than this: the lowest hashes, so not by anything they earned. */
export const MAX_CELL = 15000;
const hashOf = (id, i) => createHash('sha256').update(`${id}|${i}`).digest('hex');

/** The price model of the daily audit, measured on these hands. */
export function modelOf(hands, matrix, { curves = undefined } = {}) {
  const here = dirname(fileURLToPath(import.meta.url));
  const rawCurves =
    curves === null
      ? null
      : (curves ??
        JSON.parse(readFileSync(join(here, 'horse-hand-audit-holdem-curves.json'), 'utf8')));
  const curveTable = rawCurves ? (rawCurves.table ?? rawCurves) : null;
  return makeModel({
    matrix:
      matrix ??
      preflopMatrix({ samples: 1500, cacheDir: join(tmpdir(), 'horse-hand-audit-holdem') }),
    freqs: measureFrequencies(hands),
    bluffs: measureBluffShares(hands),
    nash: JSON.parse(readFileSync(join(here, 'horse-hand-audit-holdem-nash.json'), 'utf8')),
    rake: measureStakeRake(hands),
    curves: curveTable,
    people: curveTable ? measurePeople(hands, { lineOf, posGroup }) : null,
  });
}
/** One row per action taken by a Horse with known cards: price, result, cell. The equity too where every live card is known. */
export function priceHand(model, H) {
  const known = new Map([...H.shown, ...(H.own ?? [])]);
  const adj = allInLuck({ ...H, shown: known });
  const inBefore = (d) =>
    H.decisions.filter((x) => x.i < d.i && x.seat === d.seat).reduce((a, x) => a + x.inc, 0);
  const forced = (seat) =>
    (H.invested.get(seat) || 0) -
    H.decisions.filter((x) => x.seat === seat).reduce((a, x) => a + x.inc, 0);
  const out = [];
  for (const r of gradeExactHand(model, H)) {
    const { d } = r;
    if (d.kind === 'fold') continue;
    const uid = H.seats.get(d.seat).uid;
    const put =
      (H.invested.get(d.seat) || 0) - (H.returned.get(d.seat) || 0) - forced(d.seat) - inBefore(d);
    const won = (H.win.get(uid) || 0) - (adj?.luck.get(d.seat) ?? 0);
    const person = d.opp.map((o) => H.seats.get(o.seat)).find((s) => s && !s.horse);
    const faced = H.seats.get(d.opp.some((o) => o.seat === d.aggr) ? d.aggr : d.opp[0].seat);
    const n = { preflop: 0, flop: 3, turn: 4, river: 5 }[d.street];
    const cards = d.opp.map((o) => known.get(H.seats.get(o.seat).uid));
    let eq = null;
    if (n >= 3 && cards.every(Boolean) && d.opp.every((o) => H.seats.get(o.seat).horse))
      eq = exactEquity([known.get(uid), ...cards], H.board.slice(0, n))[0];
    out.push({
      cell: judgeCell(fieldOf(H, d), fmtClass(H.fmt), d.street, d.kind),
      g: { id: H.id, seed: d.i, who: (person ?? faced).uid, real: (won - put) / H.bb },
      pred: r.evTaken,
      pot: (d.P + Math.min(d.C, d.stack)) / H.bb,
      eq,
      eqPriced: r.eq,
      ip: d.ip,
      paid: Math.min(d.C, d.stack) / H.bb,
      over:
        (d.C > 0 && d.C >= d.stack - 1e-9) ||
        d.opp.every((o) => o.allIn) ||
        (d.street === 'river' && (d.kind === 'call' || d.ip)),
    });
  }
  return out;
}
/** One outcome per cell. The estimate's own information = its price beyond the cell's average price of a pot. */
export function judgeHoldem(priced) {
  const by = new Map();
  for (const x of priced) {
    if (!by.has(x.cell)) by.set(x.cell, []);
    by.get(x.cell).push(x);
  }
  const out = {};
  for (const [cell, all] of [...by].sort()) {
    const few =
      all.length <= MAX_CELL
        ? all
        : all
            .map((x) => [hashOf(x.g.id, x.g.seed), x])
            .sort((a, b) => (a[0] < b[0] ? -1 : 1))
            .slice(0, MAX_CELL)
            .map((x) => x[1]);
    const xs = capTop(few);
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
/** At most `max` hands, those with the lowest hash of the hand id: nothing in a hand decides whether it is read. */
export const sampleHands = (hands, max) =>
  hands.length <= max
    ? hands
    : hands
        .map((H) => [hashOf(H.id, 'hand'), H])
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .slice(0, max)
        .map((x) => x[1]);
export function readHands(files) {
  const seen = new Set();
  const out = [];
  for (const f of files) {
    const b = readFileSync(f);
    for (const r of JSON.parse(f.endsWith('.gz') ? gunzipSync(b) : b)) {
      const id = (r.hand ?? r).id;
      if (seen.has(id)) continue;
      seen.add(id);
      const H = parseHand(r);
      if (H) out.push(H);
    }
  }
  return out;
}
export function runCli(argv, { log = console.log } = {}) {
  const arg = (k) => (argv.includes(`--${k}`) ? argv[argv.indexOf(`--${k}`) + 1] : null);
  const files = (arg('in') ?? '').split(',').filter(Boolean);
  if (!files.length) {
    log('usage: --in <rows,...> [--out <judge.json>]');
    return 64;
  }
  const all = readHands(files);
  const model = modelOf(all);
  // pricing one hand takes a third of a second: a set may be read on the hands with the lowest hashes of their ids
  const hands = sampleHands(all, Number(arg('max-hands') ?? Infinity));
  const priced = [];
  for (const H of hands) for (const x of priceHand(model, H)) priced.push(x);
  if (arg('rows')) writeFileSync(arg('rows'), JSON.stringify(priced));
  const calibrated = judgeHoldem(priced);
  for (const [c, x] of Object.entries(calibrated))
    log(`${c.padEnd(34)} ${x.outcome.padEnd(15)} n ${x.n}  ${x.why}`);
  for (const fc of ['cash', 'tournament'])
    log(`${fc}: after the flop the audit may ${mayJudgeFormat(calibrated, fc) ? '' : 'NOT '}judge`);
  if (arg('out')) {
    const ts = hands.map((H) => H.ts);
    const at = (x) => new Date(x).toISOString();
    const body = {
      note: 'Written by scripts/ops/horse-hand-audit-holdem-judge.mjs. Do not edit: a cell is calibrated only by its own numbers.',
      // the assumed shares that were checked: a change of them owes a new check
      shares: REALISATION,
      hands: hands.length,
      from: at(ts.reduce((a, b) => Math.min(a, b), Infinity)),
      to: at(ts.reduce((a, b) => Math.max(a, b), 0)),
      calibrated,
    };
    const round = (k, x) => (typeof x === 'number' && !Number.isInteger(x) ? +x.toFixed(5) : x);
    writeFileSync(arg('out'), `${JSON.stringify(body, round, 1)}\n`);
  }
  return 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  process.exitCode = runCli(process.argv.slice(2));
