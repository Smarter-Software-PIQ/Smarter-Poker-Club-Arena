#!/usr/bin/env node
/**
 * Fit of horse-hand-audit-holdem-curves.json: `node ...-curves-fit.mjs <rows.jsonl>... --out <file> [--half A|B]`.
 * A row is one decision of a Horse whose cards are on record (the lane's extract: public situation, action, strength
 * percentile and kind of the hand). --half keeps the hands whose id starts 0-7 (A) or 8-f (B), for cross-checking a fit.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fitTable } from './horse-hand-audit-holdem-curves.mjs';

const STREET = { p: 'preflop', f: 'flop', t: 'turn', r: 'river' };
const files = [];
let out = null;
let half = null;
const argv = process.argv.slice(2);
while (argv.length) {
  const a = argv.shift();
  if (a === '--out') out = argv.shift();
  else if (a === '--half') half = argv.shift();
  else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
  else files.push(a);
}
if (!out || !files.length || (half && half !== 'A' && half !== 'B'))
  throw new Error('usage: <rows.jsonl>... --out <file> [--half A|B]');
const rows = [];
let from = Infinity;
let to = 0;
for (const f of files)
  for (const l of readFileSync(f, 'utf8').split('\n')) {
    if (!l) continue;
    const r = JSON.parse(l);
    if (half && ('01234567'.includes(r.h[0]) ? 'A' : 'B') !== half) continue;
    from = Math.min(from, r.t);
    to = Math.max(to, r.t);
    rows.push({
      st: STREET[r.st],
      node: r.nd,
      kind: r.a,
      pos: r.me,
      hu: !!r.hu,
      line: r.ln,
      faced: r.f,
      made: r.m,
      reraised: r.pf >= 2,
      pot: r.P,
      x: r.x,
      c: r.c,
    });
  }
const table = fitTable(rows);
for (const kinds of Object.values(table.kind))
  for (const c of Object.values(kinds))
    for (const a of Object.keys(c.e)) c.e[a] = +c.e[a].toFixed(2);
const sorted = (o) =>
  Object.fromEntries(
    Object.keys(o)
      .sort()
      .map((k) => [k, o[k]])
  );
const fit = {
  decisions: rows.length,
  from: new Date(from * 1000).toISOString(),
  to: new Date(to * 1000).toISOString(),
  half,
};
writeFileSync(
  out,
  JSON.stringify({ fit, table: { by: sorted(table.by), kind: sorted(table.kind) } }) + '\n'
);
console.log(`${rows.length} decisions, ${Object.keys(table.by).length} situations -> ${out}`);
