#!/usr/bin/env node
/**
 * Weekly all-live-options report CLI (READ-ONLY). Every Horse option ON now, measured on the last 7 and 28 days of
 * real hands with the option guard v2 valuation (changed decisions, chips from the changed decision on, people vs
 * Horses, with and without the top person, trend vs the previous period, verdict), one page ranked worst first.
 * Method: horse-live-options-report-lib.mjs, docs/ops/horse-live-options-report.md. It never changes a switch.
 *
 * Usage: node scripts/ops/horse-live-options-report.mjs [--until ISO] [--json] [--from-json bundle] [--save-bundle f]
 *          [--cache dir] [--supabase-workdir dir] [--replay-root dir [--replay-since ISO]]
 *   --replay-root: the output of scripts/ops/horse-live-options-replay.sh (the replay path, which also judges the
 *   options that keep no per-hand record); --replay-since: the instant that replay started from (for the page).
 * Exit 0 nothing at WATCH or ROLLBACK-CANDIDATE, 1 something is, 64 bad arguments, 70 a failed read.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { queryReadOnly } from './horse-exploit-report.mjs';
import { CALIBRATION_VERSION } from './horse-calibration-lib.mjs';
import { hashKey } from './horse-option-guard.mjs';
import { BOOTSTRAP_DRAWS, LIVE_MISMATCH_MAX, calibrationTable, liveCheck, msV, formatCalibration, forwardSources, guardReportV2, pricingContext } from './horse-option-guard-v2-lib.mjs';
import { calibrationOf, fetchBundle, forwardContext, readReplayRoot, replayRecordOf } from './horse-option-guard-v2-io.mjs';
import { basisCounts, formatLiveOptionsSummary, liveOptionsReport, readReceiptRegistry } from './horse-live-options-report-lib.mjs';

const EXIT_USAGE = 64;
const EXIT_FAILED = 70;
const DAY = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function parseArgs(argv) {
  const o = { until: null, json: false, fromJson: null, saveBundle: null, cache: null, supabaseWorkdir: null, replayRoot: null, replaySince: null, calibration: null, bootstrap: null, mdOut: null, foldCache: null };
  const a = Array.isArray(argv) ? argv : [];
  const need = (i, n) => {
    if (a[i] === undefined) throw new Error(`${n} requires a value`);
    return a[i];
  };
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--json') o.json = true;
    else if (x === '--until') {
      const v = need(++i, x);
      if (!ISO.test(v)) throw new Error('--until needs an ISO instant with a zone');
      o.until = Date.parse(v);
    } else if (x === '--from-json') o.fromJson = need(++i, x);
    else if (x === '--save-bundle') o.saveBundle = need(++i, x);
    else if (x === '--cache') o.cache = need(++i, x);
    else if (x === '--supabase-workdir') o.supabaseWorkdir = need(++i, x);
    else if (x === '--replay-root') o.replayRoot = need(++i, x);
    else if (x === '--calibration') o.calibration = need(++i, x);
    else if (x === '--bootstrap') o.bootstrap = Number(need(++i, x));
    else if (x === '--fold-cache') o.foldCache = need(++i, x);
    else if (x === '--md-out') o.mdOut = need(++i, x);
    else if (x === '--replay-since') {
      const v = need(++i, x);
      if (!ISO.test(v)) throw new Error('--replay-since needs an ISO instant with a zone');
      o.replaySince = Date.parse(v);
    } else if (x === '-h' || x === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${x}`);
  }
  return o;
}

export function runCli(argv, deps = {}) {
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr ?? ((s) => process.stderr.write(`${s}\n`));
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    stderr(`Error: ${e.message}`);
    return EXIT_USAGE;
  }
  if (o.help) {
    stdout(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
    return 0;
  }
  try {
    const untilMs = o.until ?? (deps.now ? deps.now() : Date.now());
    const sinceMs = untilMs - 56 * DAY;
    const bundle = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : (deps.fetchBundle ?? fetchBundle)({
          sinceMs,
          untilMs,
          historySinceMs: sinceMs,
          options: 'all',
          cache: o.cache,
          query: deps.query ?? queryReadOnly,
          supabaseWorkdir: o.supabaseWorkdir,
          log: (m) => stderr(m),
        });
    if (o.saveBundle) writeFileSync(o.saveBundle, JSON.stringify(bundle));
    const ctx = pricingContext(bundle.shown ?? [], bundle.freq ?? []);
    // every hand priced with the response rates and ranges of EARLIER days (horse-option-guard.mjs says the same)
    ctx.forward = o.foldCache
      ? forwardContext(o.foldCache, { untilMs }).forward
      : bundle.freqDays
        ? forwardSources(ctx.store, bundle.freqDays)
        : null;
    // the calibration gate: estimated lines are used only where the estimator reproduces what really happened
    const cal = deps.calibration
      ? { table: deps.calibration, file: 'given', hands: 0 }
      : calibrationOf({ file: o.calibration, replayRoot: o.replayRoot, ctx, calibrate: calibrationTable });
    ctx.calibration = cal.table;
    // the full SE of a rollback candidate: a bootstrap of the whole valuation over the known ground (--bootstrap 0: off)
    if (ctx.knownGround && o.bootstrap !== 0) ctx.boot = { kgRows: ctx.knownGround, B: o.bootstrap ?? BOOTSTRAP_DRAWS, models: [] };
    const registry = deps.registry ?? readReceiptRegistry(ROOT);
    const onAt = new Map(bundle.options.map((x) => [x.option, x.on_at]));
    const replay = o.replayRoot
      ? readReplayRoot(o.replayRoot, [...onAt.keys()], {
          sinceOf: (opt) => Math.max(o.replaySince ?? -Infinity, Date.parse(onAt.get(opt) ?? 0) || -Infinity),
          untilMs,
        })
      : {};
    const record = o.replayRoot ? replayRecordOf(o.replayRoot, [...onAt.keys()]) : null;
    for (const [opt, rp] of Object.entries(replay))
      if (rp.hands) {
        rp.row = guardReportV2(rp.hands, [{ option: opt, on_at: onAt.get(opt) ?? null }], ctx, hashKey)[0];
        // the live check: with the option on live, the live hand must have taken the replayed ON action
        rp.liveCheck = liveCheck(rp);
        if (!rp.liveCheck.ok && rp.row.verdict !== 'NOT JUDGEABLE') {
          const lc = rp.liveCheck;
          const njWhy = `replay does not match live: the live hand took the replayed ON action on ${lc.on} of ${lc.n} changes (the OFF action ${lc.off}, neither ${lc.neither}; more than ${Math.round(100 * LIVE_MISMATCH_MAX)}% differ). The replay would have said ${rp.row.verdict}: ${msV(rp.row.people.all)}`;
          rp.row = { ...rp.row, verdict: 'NOT JUDGEABLE', njWhy, note: njWhy };
        }
      }
    const rows = liveOptionsReport({ bundle, ctx, untilMs, hashKey, registry, replay });
    const calibration = { file: cal.file, hands: cal.hands ?? 0, version: CALIBRATION_VERSION, lines: Object.fromEntries(cal.table), continuation: ctx.continuation ?? null };
    if (o.json) stdout(JSON.stringify({ untilMs, replaySinceMs: o.replaySince, replayBetReadRecord: record, calibration, basis: basisCounts(rows), rows }, null, 2));
    if (!o.json || o.mdOut) {
      const page = [
        formatLiveOptionsSummary(rows, { untilMs, replaySinceMs: o.replaySince, record }),
        '',
        cal.file ? `${formatCalibration(cal.table)}\n\nCalibration sample: ${cal.hands} hands of the replay's base file.` : 'Estimator calibration: no known-ground file, so every estimated line is uncalibrated (NOT JUDGEABLE).',
      ].join('\n');
      if (o.json) writeFileSync(o.mdOut, `${page}\n`);
      else stdout(page);
    }
    return rows.some((r) => r.verdict === 'WATCH' || r.verdict === 'ROLLBACK-CANDIDATE') ? 1 : 0;
  } catch (e) {
    stderr(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
