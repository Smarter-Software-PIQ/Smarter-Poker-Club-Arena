#!/usr/bin/env node
/**
 * A TEST FILE THAT OUTGREW ITS RECORDED TIME IS NAMED (2026-12-30).
 *
 * Test files are dealt across machines by a recorded time each, refreshed by
 * hand. Nothing said when a time had gone stale. A file recorded at 349 s took
 * 848 s and held one machine for 26 minutes (#15220); that day 22 engine files
 * took over twice their recorded time and nobody had been told of one.
 *
 * A scheduled run of ci.yml on main runs every file and prints its time. When
 * one passes, a-red-main-is-paged.yml runs this on it. The table is read at the
 * commit that run tested, so a file changed since is never blamed. While a file
 * is stale one issue names it and the command that repairs it; the first run
 * without one closes it.
 *
 *   node scripts/ci/test-times-are-current.mjs <run id> <commit of that run> [--issue]
 *
 * exit 0 current, or the issue is up to date; 1 stale (without --issue); 3 could not tell.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseVitestFileDurations } from '../ops/refresh-server-test-durations.mjs';
import { parseVitestLog } from './client-test-seconds.mjs';
import { ghApiText } from './lib/gh-text.mjs';
import { runJobs } from './lib/run-jobs.mjs';

export const TITLE = 'Recorded test times are out of date';
const LABEL = 'test-times-out-of-date';
/** Over twice as long, and long enough to be a machine's time and not a slow machine's noise. */
export const TIMES_OVER = 2;
export const SECONDS_OVER = 60;

const SUITES = [
  {
    name: 'Engine tests',
    shard: /^Server Engine shard \d+\/(\d+)$/,
    parse: parseVitestFileDurations,
    table: 'server/src/testing/measuredTestDurations.json',
    seconds: (recorded) => recorded / 1000,
    refresh: 'git fetch origin main && node scripts/ops/refresh-server-test-durations.mjs',
  },
  {
    name: 'Client tests',
    shard: /^Client Unit Tests shard \d+$/,
    parse: parseVitestLog,
    table: 'scripts/ci/client-test-seconds.json',
    seconds: (recorded) => recorded,
    refresh: 'node scripts/ci/client-test-seconds.mjs',
  },
];

/** The files that took far longer than recorded, worst first. Milliseconds in, seconds out. */
export function staleTimes(measuredMs, recorded, seconds) {
  return Object.entries(measuredMs)
    .map(([path, ms]) => ({
      path,
      recorded: recorded[path] === undefined ? null : seconds(recorded[path]),
      took: ms / 1000,
    }))
    .filter(
      (file) =>
        file.took > TIMES_OVER * (file.recorded ?? 0) &&
        file.took - (file.recorded ?? 0) >= SECONDS_OVER
    )
    .sort((a, b) => b.took - (b.recorded ?? 0) - (a.took - (a.recorded ?? 0)));
}

/** What every suite of one run says. Throws when a suite cannot be read: silence is not "current". */
export function judge(jobs, { logOf, tableOf }) {
  return SUITES.map((suite) => {
    const shards = jobs.filter((job) => suite.shard.test(job.name));
    const count = Number(suite.shard.exec(shards[0]?.name ?? '')?.[1] ?? 0);
    if (!shards.length || shards.length < count)
      throw new Error(`${suite.name}: ${shards.length} of ${count || 'its'} machines in this run`);
    const measured = Object.assign({}, ...shards.map((job) => suite.parse(logOf(job.id))));
    const recorded = tableOf(suite.table).files;
    // A log format that changed would read as "nothing is stale" for ever.
    const known = Object.keys(recorded).filter((path) => path in measured).length;
    if (known < Object.keys(recorded).length / 2)
      throw new Error(`${suite.name}: the logs name only ${known} of the recorded files`);
    return { ...suite, stale: staleTimes(measured, recorded, suite.seconds) };
  });
}

export function report(suites, runId) {
  const stale = suites.filter((suite) => suite.stale.length);
  if (!stale.length) return null;
  const lines = [
    'Test files are dealt across machines by their recorded time. These took over twice as long on main, so the machine that gets one finishes late and every pull request waits for it.',
  ];
  for (const { name, stale: files, table, refresh } of stale) {
    lines.push('', `## ${name}`, '', '| File | Recorded | Took |', '| --- | --- | --- |');
    for (const file of files)
      lines.push(
        `| \`${file.path}\` | ${file.recorded === null ? 'never' : `${Math.round(file.recorded)} s`} | ${Math.round(file.took)} s |`
      );
    lines.push('', `Refresh \`${table}\` and open a pull request with it:`, '');
    lines.push('```', refresh, '```');
    if (files.some((file) => file.took > 300))
      lines.push('', 'Split a file over 300 s: no deal of whole files can shorten its machine.');
  }
  lines.push('', `Measured by CI run ${runId}. This issue closes itself when a later run agrees.`);
  return lines.join('\n');
}

/** Opens, updates or closes the one issue. */
export function keepIssue(body, gh) {
  const open = JSON.parse(gh(['issues?state=open&per_page=1&labels=' + LABEL]))[0]?.number;
  if (body && open) gh([`issues/${open}`, '-X', 'PATCH', '-f', `body=${body}`]);
  else if (body)
    gh(['issues', '-f', `title=${TITLE}`, '-f', `body=${body}`, '-f', `labels[]=${LABEL}`]);
  else if (open)
    gh([`issues/${open}`, '-X', 'PATCH', '-f', 'state=closed', '-f', 'state_reason=completed']);
  return body ? (open ? 'updated' : 'opened') : open ? 'closed' : 'none';
}

async function main([runId, head, flag]) {
  if (!/^\d+$/.test(runId ?? '') || !/^[0-9a-f]{40}$/.test(head ?? '')) {
    console.error('usage: test-times-are-current.mjs <run id> <commit of that run> [--issue]');
    return 3;
  }
  const repo = process.env.GITHUB_REPOSITORY ?? 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
  const gh = ([path, ...rest]) =>
    execFileSync('gh', ['api', `repos/${repo}/${path}`, ...rest], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      timeout: 60_000,
    });
  let body;
  try {
    const jobs = await runJobs((path) => JSON.parse(gh([path])), runId);
    body = report(
      judge(jobs, {
        logOf: (id) => ghApiText(`repos/${repo}/actions/jobs/${id}/logs`),
        tableOf: (path) =>
          JSON.parse(
            gh([`contents/${path}?ref=${head}`, '-H', 'Accept: application/vnd.github.raw'])
          ),
      }),
      runId
    );
  } catch (error) {
    console.error(`COULD NOT TELL: ${error.message}. No issue was opened or closed.`);
    return 3;
  }
  console.log(body ?? 'Every recorded test time is current.');
  if (flag === '--issue') {
    console.log(`issue: ${keepIssue(body, gh)}`);
    return 0;
  }
  return body ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  process.exitCode = await main(process.argv.slice(2));
