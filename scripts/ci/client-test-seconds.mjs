#!/usr/bin/env node
/**
 * HOW LONG EACH CLIENT TEST FILE TAKES, READ FROM GREEN RUNS (2026-12-26).
 *
 * The eight unit test machines were balanced by the size of the test files.
 * Size says little: they finished between 5.0 and 8.7 minutes. Vitest prints
 * the time of every file, so this reads the last green runs and writes the
 * median, and which files refused a pull request in the last 200 that failed. Two readers: the deal across machines (ui-test-selection.mjs) and the
 * time limit of the folder rules (first-try-checks.mjs). Neither uses it
 * to decide what is required: a stale number costs time and nothing else.
 *
 *   node scripts/ci/client-test-seconds.mjs     about 300 GitHub requests; refresh it about once a month
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ghApiText } from './lib/gh-text.mjs';
import { runJobs } from './lib/run-jobs.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FILE = join(HERE, 'client-test-seconds.json');
/** Files quicker than this are left out of the record. */
export const RECORDED_FROM = 0.7;
const QUICK = 0.2;

/** `{ path: milliseconds }` from the log of one unit test machine. */
export function parseVitestLog(log) {
  const found = {};
  const line = /✓\s+(?:\|?\s*[\w-]+\s*\|?\s+)?(tests\/\S+\.test\.tsx?) \([^)]*\)\s+(\d+)\s*ms/g;
  // eslint-disable-next-line no-control-regex
  for (const [, path, ms] of log.replace(/\u001b\[[0-9;]*m/g, '').matchAll(line))
    found[path] = Number(ms);
  return found;
}

/** The client test files that failed in the log of one unit test machine. */
export function parseRefusals(log) {
  const line = /FAIL\s+(?:\|?\s*[\w-]+\s*\|?\s+)?(tests\/\S+\.test\.tsx?)/g;
  // eslint-disable-next-line no-control-regex
  return new Set([...log.replace(/\u001b\[[0-9;]*m/g, '').matchAll(line)].map((m) => m[1]));
}

let record;
const read = () => (record ??= JSON.parse(readFileSync(FILE, 'utf8')));
/** How many pull request runs each test file refused in the days that were read. */
export const readRefusals = () => read().refusals ?? {};
/** Seconds of a file: its test cases, and what starting any file costs. */
export function secondsOf(path, files = read().files) {
  // Measured per file on those runs: a page is built for .tsx and most of the rest.
  const start = path.endsWith('.tsx') ? 1.1 : 0.5;
  return start + (files[path] ?? QUICK);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repo = 'repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  const gh = (path) =>
    execFileSync('gh', ['api', `${repo}/${path}`], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const json = (path) => JSON.parse(gh(path));
  const times = {};
  let used = 0;
  const runs = JSON.parse(
    gh('actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=40')
  ).workflow_runs;
  for (const run of runs) {
    const shards = (await runJobs(json, run.id)).filter(
      (job) => /^Client Unit Tests shard \d+$/.test(job.name) && job.conclusion === 'success'
    );
    if (shards.length < 8) continue;
    const seen = Object.assign(
      {},
      ...shards.map((j) => parseVitestLog(ghApiText(`${repo}/actions/jobs/${j.id}/logs`)))
    );
    if (Object.keys(seen).length < 4000) continue;
    for (const [path, ms] of Object.entries(seen)) (times[path] ??= []).push(ms);
    if (++used === 3) break;
  }
  if (used < 3) {
    console.error(
      `COULD NOT TELL: only ${used} complete green runs were readable; nothing written.`
    );
    process.exit(3);
  }
  const refusals = {};
  const failed = ['failure', 'cancelled'].flatMap(
    (status) =>
      JSON.parse(
        gh(`actions/workflows/ci.yml/runs?event=pull_request&status=${status}&per_page=100`)
      ).workflow_runs
  );
  for (const run of failed) {
    const refused = new Set();
    for (const job of await runJobs(json, run.id))
      if (/^Client Unit Tests shard/.test(job.name) && job.conclusion === 'failure')
        for (const path of parseRefusals(ghApiText(`${repo}/actions/jobs/${job.id}/logs`)))
          refused.add(path);
    for (const path of refused) refusals[path] = (refusals[path] ?? 0) + 1;
  }
  const files = {};
  for (const path of Object.keys(times).sort()) {
    const list = times[path].sort((a, b) => a - b);
    const seconds = Math.round(list[Math.floor(list.length / 2)] / 100) / 10;
    if (seconds >= RECORDED_FROM) files[path] = seconds;
  }
  const old = JSON.parse(readFileSync(FILE, 'utf8'));
  writeFileSync(
    FILE,
    `${JSON.stringify({ ...old, read: new Date().toISOString().slice(0, 10), refusals: Object.fromEntries(Object.entries(refusals).sort()), files }, null, 2)}\n`
  );
  console.log(`${Object.keys(files).length} files recorded from ${used} runs.`);
}
