#!/usr/bin/env node
/**
 * MERGE THE SWEEP SHARDS INTO THE ONE REPORT THE VERDICT STEPS READ (2026-12-17).
 *
 * The client browser sweep (about twenty spec files and tests/e2e/routes) ran
 * as one sequential Playwright invocation of about an hour inside
 * Post-Deploy E2E's client job, so a verdict took one to three hours and newer
 * publishes replaced queued runs before they started. It now runs as parallel
 * shard jobs (`production-e2e-sweep-shard` in post-deploy-e2e.yml), each with
 * its own isolated production account, each uploading:
 *
 *   shard.json   { shard, of, live_sha, rc }
 *   sweep.json   that shard's Playwright JSON report (or a notRunReason)
 *   fixture-non-verdicts.txt / superseded-non-verdicts.txt (when written)
 *
 * The client job downloads them into <dir>/<shard>/ and this script writes the
 * single e2e-report/sweep.json every existing verdict step already reads
 * (actually-ran, annotations, mobile skips), and appends each shard's
 * non-verdict lines to the client job's own files, so release_window and
 * phase1_verdict run unchanged.
 *
 * Fails closed (exit 1, and NO merged sweep.json is written, so
 * assert-e2e-actually-ran names the report as missing) when a pinned shard is
 * absent, its receipt is unreadable or names another shard, or its report is
 * missing. A shard that read a different live SHA than the client job is a
 * superseded non-verdict, never a silent pass. Exit 1 also when any shard's
 * suite failed, exactly as `sweep_rc` did for the sequential invocation.
 *
 *   node scripts/ci/merge-sweep-shards.mjs <shards-dir> <expected-live-sha> <shard-ids-csv> <out-dir>
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;
const NON_VERDICT_FILES = ['fixture-non-verdicts.txt', 'superseded-non-verdicts.txt'];

/** Merge Playwright JSON reports in shard order; pure. */
export function mergeReports(reports) {
  const real = reports.filter((r) => !r.notRunReason);
  if (real.length === 0) {
    return { notRunReason: reports.map((r) => r.notRunReason).join(' | ') || 'no shard reported' };
  }
  const starts = real.map((r) => Date.parse(r.stats?.startTime)).filter(Number.isFinite);
  const ends = real
    .map((r) => Date.parse(r.stats?.startTime) + Number(r.stats?.duration ?? 0))
    .filter(Number.isFinite);
  const sum = (k) => real.reduce((n, r) => n + Number(r.stats?.[k] ?? 0), 0);
  return {
    config: real[0].config,
    suites: real.flatMap((r) => r.suites ?? []),
    errors: real.flatMap((r) => r.errors ?? []),
    stats: {
      startTime: starts.length ? new Date(Math.min(...starts)).toISOString() : real[0].stats?.startTime,
      duration: starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : 0,
      expected: sum('expected'),
      skipped: sum('skipped'),
      unexpected: sum('unexpected'),
      flaky: sum('flaky'),
    },
  };
}

/**
 * Read every pinned shard and decide. Returns { report, nonVerdicts, problems, failed }.
 * `read(path)` returns file text or throws.
 */
export function collectShards(dir, expectedLiveSha, shardIds, read = (p) => readFileSync(p, 'utf8')) {
  if (!SHA.test(expectedLiveSha ?? '')) throw new Error('the client job recorded no live SHA');
  if (!shardIds.length || new Set(shardIds).size !== shardIds.length) throw new Error('the shard list is empty or repeats a shard');
  const problems = [];
  const nonVerdicts = { 'fixture-non-verdicts.txt': [], 'superseded-non-verdicts.txt': [] };
  const pinNotHeld = [];
  const reports = [];
  let failed = false;
  for (const id of shardIds) {
    let receipt;
    let report;
    try {
      receipt = JSON.parse(read(join(dir, id, 'shard.json')));
    } catch {
      problems.push(`shard ${id} uploaded no readable receipt`);
      continue;
    }
    if (String(receipt?.shard) !== String(id) || String(receipt?.of) !== String(shardIds.length)) {
      problems.push(`shard ${id} receipt names shard ${receipt?.shard} of ${receipt?.of}`);
      continue;
    }
    try {
      report = JSON.parse(read(join(dir, id, 'sweep.json')));
    } catch {
      problems.push(`shard ${id} uploaded no readable sweep report`);
      continue;
    }
    if (typeof receipt.live_sha !== 'string' || !SHA.test(receipt.live_sha)) {
      problems.push(`shard ${id} has no valid live SHA`);
      continue;
    }
    if (receipt.live_sha !== expectedLiveSha) {
      nonVerdicts['superseded-non-verdicts.txt'].push(
        `sweep.json (shard ${id} read ${receipt.live_sha})`
      );
    }
    for (const name of NON_VERDICT_FILES) {
      let text = '';
      try {
        text = read(join(dir, id, name));
      } catch {
        continue;
      }
      for (const line of text.split('\n').filter(Boolean)) nonVerdicts[name].push(`${line} (shard ${id})`);
    }
    // Only an exact true counts: a shard that followed the public address cannot
    // certify a release production has since left.
    if (receipt.pin_held !== true) pinNotHeld.push(`shard ${id} did not stay on the saved release`);
    if (Number(receipt.rc) !== 0) failed = true;
    reports.push(report);
  }
  return {
    report: problems.length ? null : mergeReports(reports),
    nonVerdicts,
    pinNotHeld,
    problems,
    failed: failed || problems.length > 0,
  };
}

function main([dir, expectedLiveSha, ids, outDir]) {
  const shardIds = String(ids ?? '').split(',').filter(Boolean);
  const result = collectShards(resolve(dir), expectedLiveSha, shardIds);
  mkdirSync(outDir, { recursive: true });
  for (const [name, lines] of Object.entries(result.nonVerdicts))
    if (lines.length) appendFileSync(join(outDir, name), `${lines.join('\n')}\n`);
  if (result.pinNotHeld.length)
    appendFileSync(join(outDir, 'pin-not-held.txt'), `${result.pinNotHeld.join('\n')}\n`);
  for (const p of result.problems) console.log(`::error::Sweep shard incomplete: ${p}.`);
  if (result.report) {
    writeFileSync(join(outDir, 'sweep.json'), JSON.stringify(result.report));
    const s = result.report.stats;
    if (s) console.log(`merged ${shardIds.length} sweep shards: ${s.expected} passed, ${s.unexpected} failed, ${s.flaky} flaky, ${s.skipped} skipped`);
  } else if (existsSync(join(outDir, 'sweep.json'))) {
    throw new Error('refusing to leave a stale sweep.json beside an incomplete shard set');
  }
  return result.failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.log(`::error::Sweep shards could not be merged: ${error.message}`);
    process.exitCode = 1;
  }
}
