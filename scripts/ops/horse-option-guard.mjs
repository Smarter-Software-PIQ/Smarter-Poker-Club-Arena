#!/usr/bin/env node
/**
 * Option guard CLI (read-only). For every Horse option switched ON in the last 14 days and still on:
 * the decisions it changed against people (its own live receipts joined to ca_hand_facts), their value
 * from the changed decision on, with and without the top person, and a verdict OK / WATCH /
 * ROLLBACK-FLAG by the lane rule (2 SE below zero over >= 30 changed decisions). Options that are not
 * OK, or whose changes this layer cannot value, are named for the replay layer
 * (scripts/ops/horse-option-guard-replay.sh); --replay <guard.json> adds its results. It never changes
 * a switch. Method: horse-option-guard-lib.mjs and docs/ops/horse-exploit-alarm-and-option-guard.md.
 *
 * Usage: node scripts/ops/horse-option-guard.mjs [--until ISO] [--days 14] [--json] [--sql]
 *          [--near-only] [--from-json file] [--replay guard.json ...] [--supabase-workdir dir]
 *          [--v2] [--cache dir] [--save-bundle file] [--replay-root dir] [--decisions]
 *   --v2 (docs/ops/horse-option-guard-v2.md): every kind of change valued, ON played minus OFF estimated
 *   (horse-option-guard-v2-lib.mjs). Without it the first version runs, unchanged. With --v2: --from-json reads a saved bundle ({options, hands, shown, freq}); --save-bundle writes one (it holds user ids
 *   and showdown cards: a local evidence folder only); --replay-root reads the replay path's output
 *   (horse-live-options-replay.sh --out) and values its changed decisions with the same code; --decisions keeps every
 *   valued decision in the --json output.
 * Exit (scripts/ops/ops-report-exit-codes.mjs, harden24 2026-12-20): 0 the report is written and no option is WATCH
 * or ROLLBACK; 10 written, an option is WATCH; 11 written, an option is ROLLBACK-FLAG (v2: ROLLBACK-CANDIDATE);
 * 64 bad arguments, 70 a failed read, 76 the database did not answer (a connection failure, tried 3 times:
 * horse-guard-db-retry.mjs): no report. Until Dec 20 a WATCH exited 1, the code Node gives a crash.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { queryReadOnly } from './horse-exploit-report.mjs';
import {
  DatabaseUnreachableError,
  EXIT_DB_UNREACHABLE,
  withBoundedRetry,
} from './horse-guard-db-retry.mjs';
import { writeFileSync } from 'node:fs';
import { CALIBRATION_VERSION } from './horse-calibration-lib.mjs';
import { reportExit } from './ops-report-exit-codes.mjs';
import {
  GUARD_DAYS,
  buildGuardSql,
  formatGuardText,
  guardReport,
} from './horse-option-guard-lib.mjs';
import {
  BOOTSTRAP_DRAWS,
  LIVE_MISMATCH_MAX,
  liveCheck,
  msV,
  calibrationTable,
  combineLayers,
  formatCalibration,
  formatLayeredGuardText,
  forwardSources,
  guardReportV2,
  pricingContext,
  rankVerdict,
  VERDICTS_V2,
} from './horse-option-guard-v2-lib.mjs';
import {
  calibrationOf,
  fetchBundle,
  forwardContext,
  readReplayRoot,
  replayRecordOf,
} from './horse-option-guard-v2-io.mjs';

const EXIT_USAGE = 64;
const EXIT_FAILED = 70;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
export const hashKey = (id) => createHash('md5').update(String(id)).digest('hex').slice(0, 10);

export function parseArgs(argv) {
  const o = {
    until: null,
    days: GUARD_DAYS,
    json: false,
    sql: false,
    nearOnly: false,
    fromJson: null,
    replay: [],
    supabaseWorkdir: null,
    v2: false,
    cache: null,
    saveBundle: null,
    replayRoot: null,
    calibration: null,
    bootstrap: null,
    foldCache: null,
    mdOut: null,
    decisions: false,
  };
  const args = Array.isArray(argv) ? argv : [];
  const need = (i, n) => {
    if (args[i] === undefined) throw new Error(`${n} requires a value`);
    return args[i];
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') o.json = true;
    else if (a === '--sql') o.sql = true;
    else if (a === '--near-only') o.nearOnly = true;
    else if (a === '--until') {
      const v = need(++i, a);
      if (!ISO.test(v)) throw new Error('--until needs an ISO instant with a zone');
      o.until = Date.parse(v);
    } else if (a === '--days') {
      const v = need(++i, a);
      if (!/^\d+$/.test(v) || +v < 1 || +v > 31) throw new Error('--days takes 1..31');
      o.days = +v;
    } else if (a === '--from-json') o.fromJson = need(++i, a);
    else if (a === '--replay') o.replay.push(need(++i, a));
    else if (a === '--supabase-workdir') o.supabaseWorkdir = need(++i, a);
    else if (a === '--v2') o.v2 = true;
    else if (a === '--cache') o.cache = need(++i, a);
    else if (a === '--save-bundle') o.saveBundle = need(++i, a);
    else if (a === '--replay-root') o.replayRoot = need(++i, a);
    else if (a === '--calibration') o.calibration = need(++i, a);
    else if (a === '--bootstrap') o.bootstrap = Number(need(++i, a));
    else if (a === '--fold-cache') o.foldCache = need(++i, a);
    else if (a === '--md-out') o.mdOut = need(++i, a);
    else if (a === '--decisions') o.decisions = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`Unknown argument: ${a}`);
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
  if (o.v2) return runV2(o, { stdout, stderr, deps });
  try {
    const untilMs = o.until ?? (deps.now ? deps.now() : Date.now());
    const sql = buildGuardSql({ untilMs, days: o.days });
    if (o.sql) {
      stdout(sql);
      return 0;
    }
    let raw = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : withBoundedRetry(deps.query ?? queryReadOnly, { ...deps.retry, log: stderr })(sql, {
          supabaseWorkdir: o.supabaseWorkdir,
        });
    if (Array.isArray(raw)) raw = raw[0];
    if (raw && raw.guard) raw = typeof raw.guard === 'string' ? JSON.parse(raw.guard) : raw.guard;
    if (!raw || !Array.isArray(raw.options) || !Array.isArray(raw.hands))
      throw new Error('unexpected query output');
    const rows = guardReport(raw.hands, raw.options, hashKey);
    const replays = o.replay.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    if (o.nearOnly) {
      for (const r of rows)
        if (r.nearFlag) stdout(`${r.option} ${new Date(r.onSince).toISOString()}`);
      return 0;
    }
    if (o.json)
      stdout(
        JSON.stringify(
          { untilMs, days: o.days, rows, replays: replays.map(({ decisions, ...r }) => r) },
          null,
          2
        )
      );
    else stdout(formatGuardText(rows, { untilMs, days: o.days, replays }));
    return reportExit({
      act: rows.some((r) => r.verdict === 'ROLLBACK-FLAG'),
      flags: rows.some((r) => r.verdict === 'WATCH'),
    });
  } catch (e) {
    stderr(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof DatabaseUnreachableError ? EXIT_DB_UNREACHABLE : EXIT_FAILED;
  }
}

const DAY = 86_400_000;
/** v2: fetch (or read) the bundle, value every changed decision, report. */
export function runV2(o, { stdout, stderr, deps }) {
  try {
    const untilMs = o.until ?? (deps.now ? deps.now() : Date.now());
    const sinceMs = untilMs - o.days * DAY;
    const bundle = o.fromJson
      ? JSON.parse(readFileSync(o.fromJson, 'utf8'))
      : (deps.fetchBundle ?? fetchBundle)({
          sinceMs,
          untilMs,
          historySinceMs: sinceMs - 14 * DAY,
          options: 'recent',
          recentDays: o.days,
          cache: o.cache,
          query: withBoundedRetry(deps.query ?? queryReadOnly, { ...deps.retry, log: stderr }),
          supabaseWorkdir: o.supabaseWorkdir,
          log: (m) => stderr(m),
        });
    if (o.saveBundle) writeFileSync(o.saveBundle, JSON.stringify(bundle));
    if (!bundle || !Array.isArray(bundle.options) || !Array.isArray(bundle.hands))
      throw new Error('unexpected bundle');
    const ctx = pricingContext(bundle.shown ?? [], bundle.freq ?? []);
    // every hand priced with the response rates and ranges of EARLIER days. A bundle without its days (saved before
    // 2026-12-25) and no --fold-cache: no estimated line can be told calibrated
    ctx.forward = o.foldCache
      ? forwardContext(o.foldCache, { untilMs }).forward
      : bundle.freqDays
        ? forwardSources(ctx.store, bundle.freqDays)
        : null;
    // the calibration gate: estimated lines are used only where the estimator reproduces what really happened
    const cal = deps.calibration
      ? { table: deps.calibration, file: 'given', hands: 0 }
      : calibrationOf({
          file: o.calibration,
          replayRoot: o.replayRoot,
          ctx,
          calibrate: calibrationTable,
        });
    ctx.calibration = cal.table;
    // the full SE of a rollback candidate: a bootstrap of the whole valuation over the known ground (--bootstrap 0: off)
    if (ctx.knownGround && o.bootstrap !== 0)
      ctx.boot = { kgRows: ctx.knownGround, B: o.bootstrap ?? BOOTSTRAP_DRAWS, models: [] };
    const recs = guardReportV2(bundle.hands, bundle.options, ctx, hashKey);
    // the replay path (horse-live-options-replay.sh --out <root>): each option judged from its switch ON
    const onAt = new Map(bundle.options.map((x) => [x.option, x.on_at]));
    const rps = o.replayRoot
      ? readReplayRoot(o.replayRoot, [...onAt.keys()], {
          sinceOf: (opt) => Math.max(sinceMs, Date.parse(onAt.get(opt) ?? 0) || sinceMs),
          untilMs,
        })
      : {};
    const record = o.replayRoot ? replayRecordOf(o.replayRoot, [...onAt.keys()]) : null;
    for (const [opt, rp] of Object.entries(rps))
      if (rp.hands) {
        rp.row = guardReportV2(
          rp.hands,
          [{ option: opt, on_at: onAt.get(opt) ?? null }],
          ctx,
          hashKey
        )[0];
        // the live check: with the option on live, the live hand must have taken the replayed ON action
        rp.liveCheck = liveCheck(rp);
        if (!rp.liveCheck.ok && rp.row.verdict !== 'NOT JUDGEABLE') {
          const lc = rp.liveCheck;
          const njWhy = `replay does not match live: the live hand took the replayed ON action on ${lc.on} of ${lc.n} changes (the OFF action ${lc.off}, neither ${lc.neither}; more than ${Math.round(100 * LIVE_MISMATCH_MAX)}% differ). The replay would have said ${rp.row.verdict}: ${msV(rp.row.people.all)}`;
          rp.row = { ...rp.row, verdict: 'NOT JUDGEABLE', njWhy, note: njWhy };
        }
      }
    const rows = recs
      .map((rec) => {
        const rp = rps[rec.option] ?? null;
        const c = combineLayers(rec, rp);
        // a rollback candidate's page line says whether it rests on one person, and which SE it used
        const cmp = (w, x) =>
          x && x.onCompare && x.onCompare.estimated.n
            ? `${w}: ON as estimated ${msV(x.onCompare.estimated)}, ON as it really went ${msV(x.onCompare.realised)}`
            : null;
        const why =
          c.why ??
          (c.verdict === 'ROLLBACK-CANDIDATE' || c.verdict === 'WATCH'
            ? [
                rec?.verdict === 'ROLLBACK-CANDIDATE' ? `records: ${rec.note}` : null,
                rp?.row?.verdict === 'ROLLBACK-CANDIDATE' ? `replay: ${rp.row.note}` : null,
                cmp('records', rec),
                cmp('replay', rp?.row),
              ]
                .filter(Boolean)
                .join(' / ') || null
            : null);
        return {
          option: rec.option,
          onSince: rec.onSince,
          rec,
          rp,
          ...c,
          why,
          nearZ: Math.min(rec.nearZ ?? 99, rp?.row?.nearZ ?? 99),
        };
      })
      .sort(
        (a, b) =>
          rankVerdict(b.verdict) - rankVerdict(a.verdict) ||
          a.nearZ - b.nearZ ||
          a.option.localeCompare(b.option)
      );
    if (o.nearOnly) {
      for (const r of rows)
        if (r.verdict !== 'OK' || r.nearZ < -1)
          stdout(`${r.option} ${new Date(r.onSince).toISOString()}`);
      return 0;
    }
    const strip = (r) => {
      if (!r) return r;
      const { decisions, ...rest } = r;
      return o.decisions ? r : rest;
    };
    if (o.json)
      stdout(
        JSON.stringify(
          {
            untilMs,
            days: o.days,
            version: 2,
            replayBetReadRecord: record,
            calibration: {
              file: cal.file,
              hands: cal.hands ?? 0,
              version: CALIBRATION_VERSION,
              lines: Object.fromEntries(cal.table),
              continuation: ctx.continuation ?? null,
            },
            rows: rows.map((r) => ({
              ...r,
              rec: strip(r.rec),
              rp: r.rp
                ? {
                    status: r.rp.status,
                    nodes: r.rp.nodes,
                    changed: r.rp.changed,
                    neither: r.rp.neither,
                    row: strip(r.rp.row),
                  }
                : null,
            })),
          },
          null,
          2
        )
      );
    if (!o.json || o.mdOut) {
      const buf = [];
      const put = o.json ? (x) => buf.push(x) : stdout;
      put(formatLayeredGuardText(rows, { untilMs, days: o.days }));
      put('');
      put(`Bet-read record read by the replay: ${record ? record.text : 'no replay was read'}.`);
      put('');
      put(
        cal.file
          ? `${formatCalibration(cal.table)}\n\nCalibration sample: ${cal.hands} hands of the replay's base file.`
          : 'Estimator calibration: no known-ground file, so every estimated line is uncalibrated (NOT JUDGEABLE).'
      );
      if (o.json) writeFileSync(o.mdOut, `${buf.join('\n')}\n`);
    }
    return reportExit({
      act: rows.some((r) => r.verdict === 'ROLLBACK-CANDIDATE'),
      flags: rows.some((r) => VERDICTS_V2.indexOf(r.verdict) >= VERDICTS_V2.indexOf('WATCH')),
    });
  } catch (e) {
    stderr(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    return e instanceof DatabaseUnreachableError ? EXIT_DB_UNREACHABLE : EXIT_FAILED;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
