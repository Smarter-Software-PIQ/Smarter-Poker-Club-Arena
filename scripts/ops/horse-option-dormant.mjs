#!/usr/bin/env node
/**
 * ON Horse options that have not acted (READ-ONLY; dead24, 2026-12-21). Method and verdicts:
 * scripts/ops/horse-option-dormant-lib.mjs and docs/ops/horse-option-dormant.md. It never changes a switch.
 *
 * Usage: node scripts/ops/horse-option-dormant.mjs [--days 14] [--until ISO] [--json] [--from-json bundle.json]
 *          [--save-bundle bundle.json]
 * Exit (scripts/ops/ops-report-exit-codes.mjs): 0 every ON option with a receipt acted in the window; 10 one or more
 * ON options PRE-EMPTED or NOT ACTED in the window; 12 a read failed (named on stderr, verdicts say UNREAD); 64 bad
 * arguments; 70 no report.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readActedReceiptsTable, readDeclaredHorseOptions } from './horse-option-declarations.mjs';
import {
  ACTIVITY_RECEIPTS_FILE,
  DEFAULT_DAYS,
  ON_OPTIONS_SQL,
  dormantReport,
  formatDormantReport,
  ownReceipts,
  personReceiptsSql,
  telemetrySql,
} from './horse-option-dormant-lib.mjs';
import { PREEMPTION_FILE, parsePreemptionRecord } from './horse-option-preemption-lib.mjs';
import { readReceiptRegistry } from './horse-live-options-report-lib.mjs';
import { EXIT_FAILED, EXIT_USAGE, reportExit } from './ops-report-exit-codes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The activity receipts declared for options whose acted receipts do not show them acting ({} when absent). */
export function readActivityReceipts(root = ROOT) {
  try {
    return JSON.parse(readFileSync(join(root, ACTIVITY_RECEIPTS_FILE), 'utf8')).options ?? {};
  } catch {
    return {};
  }
}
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
      if (!Number.isInteger(o.days) || o.days < 1 || o.days > 90)
        throw new Error('--days is a whole number 1..90');
    } else if (a === '--until') {
      const v = need();
      if (!ISO.test(v)) throw new Error('--until needs an ISO instant with a zone');
      o.until = Date.parse(v);
    } else if (a === '--json') o.json = true;
    else if (a === '--from-json') o.fromJson = need();
    else if (a === '--save-bundle') o.saveBundle = need();
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return o;
}

/** The options that record per hand: the frozen list plus every declaration that carries handReceipts. */
export function perHandOptions(root = ROOT) {
  const set = new Set(readReceiptRegistry(root));
  for (const d of readDeclaredHorseOptions(root)) if (d.handReceipts) set.add(d.name);
  return [...set].sort();
}

/** Reads the bundle from production through `query` (read-only); a failed part is null and named in `errors`. */
export function readBundle({ query, untilMs, days, root = ROOT }) {
  const errors = [];
  const options = query(ON_OPTIONS_SQL);
  const receipts = ownReceipts(
    readActedReceiptsTable(root),
    options.map((o) => o.option),
    readActivityReceipts(root)
  );
  let telemetry = null;
  try {
    const sql = telemetrySql(receipts, { untilMs, days });
    telemetry = sql ? query(sql) : [];
  } catch (e) {
    errors.push(`telemetry: ${String(e?.message ?? e).slice(0, 200)}`);
  }
  let person = null;
  try {
    person = query(personReceiptsSql({ untilMs, days }));
  } catch (e) {
    errors.push(`person-hand receipts: ${String(e?.message ?? e).slice(0, 200)}`);
  }
  return {
    untilMs,
    days,
    options,
    telemetry,
    person,
    perHandOptions: perHandOptions(root),
    errors,
  };
}

export function run(
  argv,
  {
    query,
    stdout = (s) => process.stdout.write(`${s}\n`),
    stderr = (s) => process.stderr.write(`${s}\n`),
    now = () => Date.now(),
    root = ROOT,
  } = {}
) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    stderr(String(e.message));
    return EXIT_USAGE;
  }
  if (o.help) {
    stdout(
      'node scripts/ops/horse-option-dormant.mjs [--days 14] [--until ISO] [--json] [--from-json f] [--save-bundle f]'
    );
    return 0;
  }
  let bundle;
  try {
    bundle = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : readBundle({ query, untilMs: o.until ?? now(), days: o.days, root });
    if (o.saveBundle) writeFileSync(o.saveBundle, JSON.stringify(bundle));
  } catch (e) {
    stderr(`FAILED: ${String(e?.message ?? e).slice(0, 300)}`);
    return EXIT_FAILED;
  }
  for (const e of bundle.errors ?? []) stderr(`READ FAILED: ${e}`);
  let preemption = null;
  try {
    preemption = parsePreemptionRecord(readFileSync(join(root, PREEMPTION_FILE), 'utf8'));
  } catch (e) {
    stderr(
      `READ FAILED: ${PREEMPTION_FILE}: ${String(e?.message ?? e).slice(0, 200)} (no option can be called PRE-EMPTED)`
    );
    bundle.errors = [...(bundle.errors ?? []), 'pre-emption record'];
  }
  const receipts = ownReceipts(
    readActedReceiptsTable(root),
    bundle.options.map((x) => x.option),
    readActivityReceipts(root)
  );
  const rep = dormantReport({
    bundle,
    receipts,
    preemption,
    days: bundle.days ?? o.days,
    untilMs: bundle.untilMs,
  });
  const incomplete = rep.incomplete || (bundle.errors ?? []).length > 0;
  stdout(
    o.json
      ? JSON.stringify({ ...rep, incomplete }, null, 2)
      : formatDormantReport({ ...rep, incomplete })
  );
  return reportExit({ flags: rep.flags, incomplete });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { queryReadOnly } = await import('./horse-exploit-report.mjs');
  process.exitCode = run(process.argv.slice(2), { query: (sql) => queryReadOnly(sql) });
}
