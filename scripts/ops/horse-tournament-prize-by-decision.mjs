#!/usr/bin/env node
/**
 * The weekly read of what Horses' preflop all-in decisions near the money are worth in prize money (READ-ONLY; shortcalls24,
 * 2026-12-21). Method: scripts/ops/horse-tournament-prize-by-decision-lib.mjs, docs/ops/horse-tournament-prize-by-decision.md.
 * It never changes a switch and selects no hole card.
 *
 * Usage: node scripts/ops/horse-tournament-prize-by-decision.mjs [--days 7] [--until ISO] [--json] [--from-json bundle.json]
 *          [--save-bundle bundle.json]
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 no kind of decision loses; 10 WATCH: a cell of 40 or more is below zero by 2
 * standard errors; 11 LEAK: a cell of 100 or more is below by 3; 12 some events could not be read; 14 every cell has too
 * few; 64 bad arguments; 70 no report.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_DAYS,
  decisionsOf,
  eventsSql,
  formatPrizeReport,
  handsSql,
  prizeReport,
} from './horse-tournament-prize-by-decision-lib.mjs';
import {
  EXIT_FAILED,
  EXIT_REPORT_TOO_FEW,
  EXIT_USAGE,
  reportExit,
} from './ops-report-exit-codes.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
export function parseArgs(argv) {
  const o = { days: DEFAULT_DAYS, until: null, json: false, fromJson: null, saveBundle: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const need = () => {
      if (argv[i + 1] === undefined) throw new Error(`${a} requires a value`);
      return argv[++i];
    };
    if (a === '--days') {
      o.days = Number(need());
      if (!Number.isInteger(o.days) || o.days < 1 || o.days > 31)
        throw new Error('--days is a whole number 1..31');
    } else if (a === '--until') {
      const v = need();
      if (!ISO.test(v)) throw new Error('--until needs an ISO instant with a zone');
      o.until = Date.parse(v);
    } else if (a === '--json') o.json = true;
    else if (a === '--from-json') o.fromJson = need();
    else if (a === '--save-bundle') o.saveBundle = need();
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

/** The hands of an event are read from the time its field was 1.4 times the places paid (every table is seen by the money). */
export function readFrom(event) {
  const ent = event.ent ?? [];
  const paid = ent.filter((e) => Number(e[3]) > 0).length;
  const outs = ent
    .map((e) => e[4])
    .filter(Boolean)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const at = ent.length - Math.ceil(Math.max(1.4 * paid, paid + 0.08 * ent.length));
  return paid > 0 && outs.length > 0 ? (outs[Math.max(0, at - 1)] ?? null) : null;
}

export function readBundle({ query, from, to }) {
  const errors = [];
  const events = [];
  for (const { j } of query(eventsSql(from, to))) {
    const event = typeof j === 'string' ? JSON.parse(j) : j;
    const since = readFrom(event);
    if (since === null) continue;
    try {
      const hands = query(handsSql(event.id, since)).map((r) =>
        typeof r.j === 'string' ? JSON.parse(r.j) : r.j
      );
      events.push({ ...event, hands });
    } catch (e) {
      errors.push(`event ${event.id}: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  return { from, to, events, errors };
}

export function run(
  argv,
  {
    query,
    stdout = (s) => process.stdout.write(`${s}\n`),
    stderr = (s) => process.stderr.write(`${s}\n`),
    now = () => Date.now(),
  } = {}
) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    stderr(String(e.message));
    return EXIT_USAGE;
  }
  let bundle;
  try {
    const to = o.until ?? now();
    bundle = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : readBundle({
          query,
          from: new Date(to - o.days * 86_400_000).toISOString(),
          to: new Date(to).toISOString(),
        });
    if (o.saveBundle) writeFileSync(o.saveBundle, JSON.stringify(bundle));
  } catch (e) {
    stderr(`FAILED: ${String(e?.message ?? e).slice(0, 300)}`);
    return EXIT_FAILED;
  }
  for (const e of bundle.errors ?? []) stderr(`READ FAILED: ${e}`);
  const rows = [];
  let hands = 0;
  for (const e of bundle.events) {
    hands += e.hands.length;
    // one push per row: an event can hold more rows than a call takes arguments
    for (const r of decisionsOf(e, e.hands)) rows.push(r);
  }
  const rep = prizeReport(rows);
  const meta = { from: bundle.from, to: bundle.to, events: bundle.events.length, hands };
  stdout(o.json ? JSON.stringify({ ...meta, ...rep }, null, 2) : formatPrizeReport(rep, meta));
  const incomplete = (bundle.errors ?? []).length > 0;
  if (rep.tooFew && !incomplete) return EXIT_REPORT_TOO_FEW;
  return reportExit({ act: rep.act, flags: rep.flags, incomplete });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { queryReadOnly } = await import('./horse-exploit-report.mjs');
  process.exitCode = run(process.argv.slice(2), { query: (sql) => queryReadOnly(sql) });
}
