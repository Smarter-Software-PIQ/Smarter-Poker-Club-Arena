#!/usr/bin/env node
/**
 * WHICH TESTS FAIL BY CHANCE (2026-12-26): jobs that failed and then passed on the same
 * commit when somebody started the run again. docs/ops/random-test-failures.md.
 *
 *   node scripts/ops/random-test-failures.mjs [--days 3]
 *
 * Reads only, and only when asked; it starts and changes nothing. Exit 3: could not tell.
 * The hourly audit asks the same question by itself: scripts/ci/pipeline-watch.mjs.
 */
import { execFileSync } from 'node:child_process';
import { ghApiText } from '../ci/lib/gh-text.mjs';
import { pathToFileURL } from 'node:url';

const REPO = 'repos/Smarter-Software-PIQ/Smarter-Poker-Club-Arena';
/** Jobs that only repeat what another job said. */
const REPEATS =
  /^(?:Draft run of|What this run verified|End this run|Client Unit Tests \(|Server Engine \(|CSS Beat E2E|TypeScript Check)/;

/** Jobs that failed in one attempt and passed in the next. */
export function byChance(first, second) {
  const later = new Map(second.map((job) => [job.name, job.conclusion]));
  // Without shards that job is the tests of a simple change, and repeats nobody.
  const repeats = (name) =>
    REPEATS.test(name) &&
    !(
      name === 'Client Unit Tests (vitest)' &&
      !first.some((job) => /^Client Unit Tests shard \d/.test(job.name))
    );
  return first.filter(
    (job) =>
      ['failure', 'timed_out'].includes(job.conclusion) &&
      !repeats(job.name) &&
      later.get(job.name) === 'success'
  );
}

/** What a job log says failed: the tests, or else the error lines. */
export function whatFailed(log) {
  const lines = log
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .map((line) => line.replace(/^\d{4}-\S+Z /, '').trimEnd());
  const tests = lines.filter((line) => /^\s*FAIL\s/.test(line)).map((line) => line.trim());
  const errors = lines
    .filter((line) => line.startsWith('##[error]') && !/exit code/.test(line))
    .map((line) => line.slice(9));
  return [...new Set(tests.length ? tests : errors)].slice(0, 3).map((line) => line.slice(0, 200));
}

// The shared reader: a job log is not JSON, and the hosted gh refuses its colour codes.
const ask = (path) => ghApiText(`${REPO}/${path}`, execFileSync, { maxBuffer: 1 << 29 });
/** One read among hundreds that GitHub answers with a 5xx does not lose the list. */
const gh = (path) => {
  try {
    return ask(path);
  } catch (error) {
    if (!/HTTP 5\d\d/.test(String(error.stderr))) throw error;
    return ask(path);
  }
};

/**
 * GitHub answers 502, every time, to a hundred jobs of some restarted runs, and thirty at a time without
 * trouble (4 of 14 runs on January 1, 2027). One such run lost this whole list, and the hourly watch the
 * tests of that run.
 */
export const JOBS_A_PAGE = 30;
export const attemptJobsPath = (run, attempt, page) =>
  `actions/runs/${run}/attempts/${attempt}/jobs?per_page=${JOBS_A_PAGE}&page=${page}`;

function main(argv) {
  const days = Number(argv[argv.indexOf('--days') + 1]) || 3;
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19) + 'Z';
  const jobs = (run, attempt) => {
    const all = [];
    for (let page = 1; ; page += 1) {
      const some = JSON.parse(gh(attemptJobsPath(run, attempt, page))).jobs;
      all.push(...some);
      if (some.length < JOBS_A_PAGE) return all;
    }
  };
  const seen = new Map();
  let again = 0;
  let unread = 0;
  for (let page = 1; page <= 10; page += 1) {
    const runs = JSON.parse(
      gh(
        `actions/workflows/ci.yml/runs?event=pull_request&created=%3E${since}&per_page=100&page=${page}`
      )
    ).workflow_runs;
    for (const run of runs.filter((one) => one.run_attempt > 1)) {
      again += 1;
      for (let attempt = 1; attempt < run.run_attempt; attempt += 1)
        for (const job of byChance(jobs(run.id, attempt), jobs(run.id, attempt + 1))) {
          let said;
          try {
            said = whatFailed(ghApiText(`${REPO}/actions/jobs/${job.id}/logs`));
          } catch {
            unread += 1;
          }
          const step = job.steps?.find((one) => one.conclusion === 'failure')?.name ?? 'no step';
          const key = said?.length ? said[0] : `${job.name}: ${step}`;
          seen.set(key, [...(seen.get(key) ?? []), job.html_url]);
        }
    }
    if (runs.length < 100) break;
  }
  console.log(`${again} runs were started again in ${days} days.`);
  for (const [what, urls] of [...seen].sort((a, b) => b[1].length - a[1].length))
    console.log(`${String(urls.length).padStart(3)}  ${what}\n     ${urls.at(-1)}`);
  if (unread) console.log(`${unread} logs could not be read; those jobs are listed by step.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const why = String(error.stderr || error.message).split('\n')[0];
    console.error(`Could not tell: GitHub did not answer (${why}).`);
    process.exit(3);
  }
}
