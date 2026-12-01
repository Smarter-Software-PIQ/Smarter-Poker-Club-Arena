#!/usr/bin/env node
/**
 * Fits scripts/ops/horse-hand-audit-omaha-lib/realisation-se.json: the equity realisation of every price branch measured
 * from REALISED chips and its standard error (horse-hand-audit-omaha-lib/realisation.mjs). The PLO hand audit reads only
 * the standard error (the noise-corrected gap, grade.mjs `nc`); no price reads the realisation value (job B, P14).
 *
 *   node scripts/ops/omaha-audit-realisation-fit.mjs --rows <saved audit rows .json> --window "<text>" [--out <file>]
 *
 * --rows: the hand audit's saved query rows WITH the Horses' own cards (horse-hand-audit-omaha.mjs --horse-own-cards
 * --save-json), so every Horse decision is graded, not only the showdown ones (a showdown-only fit would measure the
 * hands that went to showdown). Reads no database itself. Writes numbers only.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHand } from './horse-hand-audit-omaha-lib/hand.mjs';
import { measurePopulation } from './horse-hand-audit-omaha-lib/pop.mjs';
import { gradeDecision, DEFAULTS, REALISE } from './horse-hand-audit-omaha-lib/grade.mjs';
import { realisationSample, fitRealisation } from './horse-hand-audit-omaha-lib/realisation.mjs';

/** graded fit samples from saved rows (people+Horse PLO hands; hero = shown or the Horse's own cards) */
export function realisationSamplesOf(rows, tables, opts = DEFAULTS) {
  const seen = new Set();
  const hands = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const h = parseHand(r);
    if (!['plo4', 'plo5'].includes(h.gv) || !(h.hasPerson && h.hasHorse)) continue;
    hands.push(h);
  }
  const pop = measurePopulation(hands);
  const samples = [];
  for (const h of hands) {
    if (h.bomb || h.rit) continue;
    for (let di = 0; di < h.decisions.length; di++) {
      const d = h.decisions[di];
      if (d.street === 'preflop' || d.origin === 'forced' || !h.byUid.get(d.u)?.isHorse) continue;
      const cards = h.shown.get(d.u) ?? h.own?.get(d.u);
      if (!cards) continue;
      const hg = h.shown.has(d.u) ? h : { ...h, shown: new Map(h.shown).set(d.u, cards) };
      const g = gradeDecision(hg, di, tables, pop, {
        ...opts,
        twoStreet: false,
        noiseCorrected: false,
      });
      const s = realisationSample(hg, di, g);
      if (s) samples.push(s);
    }
  }
  return { samples, hands: hands.length };
}

/** the audit's assumed share for a street x branch pool (the prior of the fit) */
export const assumedShare = (pool) => {
  const [st, branch] = pool.split('|');
  if (st === 'river') return 1;
  const r = REALISE[st];
  return branch ? (r.ip + r.oop) / 2 : 1;
};

function main(argv) {
  const opt = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const here = dirname(fileURLToPath(import.meta.url));
  const lib = join(here, 'horse-hand-audit-omaha-lib');
  const rowsFile = opt('rows');
  if (!rowsFile) throw new Error('--rows <saved audit rows with own cards> is required');
  const tables = JSON.parse(readFileSync(join(lib, 'range-tables.json'), 'utf8'));
  const rows = JSON.parse(readFileSync(rowsFile, 'utf8'));
  const { samples, hands } = realisationSamplesOf(rows, tables);
  const table = fitRealisation(samples, assumedShare, {
    version: `v1-${new Date().toISOString().slice(0, 10)}`,
    note: 'Measured by scripts/ops/omaha-audit-realisation-fit.mjs: equity realisation per game|street|branch|position|hu-mw, sum(realised + paid) / sum(equity x pot), and its ratio-estimator standard error, from realised chips of every graded Horse decision (own cards), people+Horse PLO cash hands. The audit reads only se (noise-corrected gap); R is recorded, never priced.',
    window: opt('window') ?? '',
    hands,
    samples: samples.length,
  });
  const out = opt('out') ?? join(lib, 'realisation-se.json');
  writeFileSync(out, JSON.stringify(table, null, 1) + '\n');
  console.log(JSON.stringify({ hands, samples: samples.length, pooled: table.pooled }));
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main(process.argv.slice(2));
