#!/usr/bin/env node
// scripts/ops/horse-option-shadow-watch.mjs
// Read-only watcher of one live Horse option shadow trial (PLO or hold'em). See docs/ops/horse-option-shadow-watch.md.
//
// Security invariant: SELECTs only, through `supabase db query --linked -o json --agent=no` (the switch CLI's
// defaultQueryDb), and one GET of the engine's public /metrics (the live Horse error counters). Never reads, sources
// or prints `.env` or a key. Writes nothing anywhere.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defaultQueryDb } from './horse-option-switch.mjs';
import { readHorseErrors } from './horse-errors-lib.mjs';
import {
  USAGE,
  buildWatchQueries,
  evaluateWatch,
  formatWatchReport,
  mergeWatchPages,
  parseWatchArgs,
} from './horse-option-shadow-watch-lib.mjs';
import {
  EXIT_UNKNOWN,
  boundedReadTimeoutMs,
  dayPages,
  readFailure,
  unknownVerdictLine,
} from './read-only-query-lib.mjs';

export async function runWatch(argv, deps = {}) {
  // Read-only: a bounded, longer timeout than the switch's write path (read-only-query-lib).
  const queryDb =
    deps.queryDb ?? ((sql) => defaultQueryDb(sql, { timeoutMs: boundedReadTimeoutMs() }));
  const now = deps.now ?? (() => Date.now());
  const stdout = deps.stdout ?? ((s) => process.stdout.write(`${s}\n`));
  let args;
  try {
    args = parseWatchArgs(argv);
  } catch (err) {
    stdout(`ERROR: ${err?.message || String(err)}\n${USAGE}`);
    return { exitCode: 2, report: null };
  }
  if (args.help) {
    stdout(USAGE);
    return { exitCode: 0, report: null };
  }
  const queries = buildWatchQueries(args);
  for (const [name, sql] of Object.entries(queries))
    if (!/^SELECT /.test(sql)) throw new Error(`refusing a non-SELECT query (${name})`);
  const rows = {};
  try {
    rows.switchRows = await queryDb(queries.switchRows);
    rows.workers = await queryDb(queries.workers);
    // The two jsonb reads are paged by day: one statement never scans the whole window (2026-12-17).
    const pages = dayPages(args.since, now());
    if (pages.length <= 1) {
      rows.fires = await queryDb(queries.fires);
      rows.latency = await queryDb(queries.latency);
    } else {
      const got = [];
      for (const page of pages) {
        const q = buildWatchQueries({ ...args, since: page.since, until: page.until });
        got.push({ fires: await queryDb(q.fires), latency: await queryDb(q.latency) });
      }
      Object.assign(rows, mergeWatchPages(got));
    }
    // Horse errors: the one shared three-source read (never this watcher's own count of horse_error_log)
    rows.horseErrors = await readHorseErrors({
      since: args.since,
      queryDb,
      ...(deps.fetchMetricsText ? { fetchMetricsText: deps.fetchMetricsText } : {}),
    });
  } catch (err) {
    // A read that failed or ran out of time has NO answer: UNKNOWN, exit 3. Never DIRTY (the option did nothing).
    const failure = readFailure(err);
    stdout(`ERROR: ${failure.detail}`);
    stdout(unknownVerdictLine(failure));
    return { exitCode: EXIT_UNKNOWN, report: { verdict: 'UNKNOWN', ...failure } };
  }
  const report = evaluateWatch(args, rows);
  stdout(args.json ? JSON.stringify(report, null, 2) : formatWatchReport(report));
  if (args.json) stdout(formatWatchReport(report).split('\n').at(-1));
  return { exitCode: report.verdict === 'CLEAN' ? 0 : 1, report };
}

const isDirectRun =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  runWatch(process.argv.slice(2))
    .then(({ exitCode }) => process.exit(exitCode))
    .catch((err) => {
      // The watch itself failed: that is not the option misbehaving. UNKNOWN, never DIRTY (2026-12-17).
      const failure = readFailure(err);
      console.error(`ERROR: ${failure.detail}`);
      console.log(unknownVerdictLine(failure));
      process.exit(EXIT_UNKNOWN);
    });
}
