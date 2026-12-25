#!/usr/bin/env node
/**
 * A waiting publication ends early when a newer one already carries it (2026-12-24).
 *
 * Every publication ships the whole of main at its target, so when two are
 * waiting the newer one contains the older one. Publishing both costs players
 * the older one's whole turn, and it can lose the newer one: GitHub keeps ONE
 * pending job in the production lock, so an older run that arrives last cancels
 * a newer run that was already waiting there.
 *
 * This run stands down only for a run that is ALL of these:
 *
 *   newer     its target is a strict descendant of this one (never the clock,
 *             never the run number: runs finish in any order);
 *   proven    its client tests passed (or its tree was already proven), its
 *             bundle is built and sealed, and its source was validated;
 *   not lost  its origin job has not failed, been cancelled or been skipped,
 *             and it has not itself stood down;
 *   not going to be refused where this one would be let through: nothing the
 *             origin's own gates read differs between the two targets.
 *
 * So a newer run that is still testing, that failed, or that a gate would stop
 * never strands older good work: this run carries on and publishes. It cancels
 * nothing. A run that holds the production lock never asks this question.
 *
 * Anything that cannot be read means "carry on" (CLAUDE.md 10.86): the origin's
 * own stand-down still refuses to put an older client over a newer one.
 *
 * usage: node scripts/ci/publish-superseded-by-newer.mjs <target sha>
 * writes superseded, by_run and by_sha to GITHUB_OUTPUT. Always exits 0.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAND_DOWN_STEP, publisherJobKey } from './publisher-job-identity.mjs';

const SHA = /^[0-9a-f]{40}$/;
const PREFIX = 'client-publication / ';
export { STAND_DOWN_STEP };
const SHARDS = 16;
/** How many waiting runs are looked at, newest first. */
export const MAX_CANDIDATES = 8;

/**
 * What publish-to-origin's own gates read from the target. When any of it
 * differs, the newer run can be refused where this one would be admitted.
 */
const GATE_INPUTS = [
  /^\.github\/workflows\/publish-club-arena[^/]*\.yml$/,
  /^src\/components\/legal\//,
  /^scripts\/ci\/(?:check-|hold-publish-|certificates\/)/,
  /^server\/package(?:-lock)?\.json$/,
];
export const readByAGate = (path) => GATE_INPUTS.some((pattern) => pattern.test(path));

/** The client target a run is publishing, from its own sealed bundle, or null. */
export function targetOf(artifacts) {
  const names = (artifacts || [])
    .filter((a) => a?.expired === false)
    .map((a) => /^club-arena-dist-([0-9a-f]{40})$/.exec(a.name)?.[1])
    .filter(Boolean);
  return names.length === 1 ? names[0] : null;
}

/** Has this run done everything but publish, without having lost its turn? */
export function isProven(payload) {
  const jobs = payload?.jobs;
  if (!Array.isArray(jobs) || payload.total_count !== jobs.length) return false;
  const passed = (job) => job.status === 'completed' && job.conclusion === 'success';
  const only = (name) => {
    const found = jobs.filter((job) => job.name === `${PREFIX}${name}`);
    return found.length === 1 ? found[0] : null;
  };
  const build = only('build-and-store');
  const floor =
    only('Validate The Selected Client Publication Source') ?? only('publication-floor');
  const admit = only('admit');
  if (!build || !floor || !admit || ![build, floor, admit].every(passed)) return false;
  if ((build.steps || []).some((s) => s.name === STAND_DOWN_STEP && s.conclusion !== 'skipped'))
    return false;

  const tests = jobs.filter((job) => job.name.startsWith(`${PREFIX}client-tests`));
  const provenElsewhere = tests.length === 1 && tests[0].conclusion === 'skipped';
  const allPassed =
    new Set(tests.map((job) => job.name)).size === SHARDS &&
    tests.length === SHARDS &&
    tests.every(passed);
  if (!provenElsewhere && !allPassed) return false;

  // The caller job stands in the list while it waits for the lock.
  const lost = (job) => job.status === 'completed' && job.conclusion !== 'success';
  return !jobs.some(
    (job) =>
      (publisherJobKey(job.name) === 'publish-to-origin' || job.name === `${PREFIX}production`) &&
      lost(job)
  );
}

/** Is `to` a strict descendant of `from` with the same answers at every origin gate? */
export function carriesSafely(comparison) {
  if (comparison?.status !== 'ahead' || !(comparison.ahead_by > 0) || comparison.behind_by !== 0)
    return { ok: false, why: `it is ${comparison?.status ?? 'unreadable'}, not a descendant` };
  const files = comparison.files;
  // GitHub lists at most 300 files; past that a gate input could be hidden.
  if (!Array.isArray(files) || files.length >= 300)
    return { ok: false, why: 'the difference is too large to read in full' };
  const gate = files
    .flatMap((f) => [f.filename, f.previous_filename])
    .filter(Boolean)
    .find(readByAGate);
  if (gate) return { ok: false, why: `it changes ${gate}, which an origin gate reads` };
  return { ok: true };
}

/**
 * The newer publication this one can stand down for, or null.
 *   runs()                 publisher runs on main that have not completed
 *   artifacts(id) jobs(id) that run's own record
 *   compare(from, to)      the commit comparison
 * One unreadable run only removes that run from consideration.
 */
export async function findSuccessor({
  target,
  runId,
  runs,
  artifacts,
  jobs,
  compare,
  log = () => {},
}) {
  if (!SHA.test(target || '')) return null;
  const waiting = (await runs())
    .filter((run) => String(run.id) !== String(runId) && run.status !== 'completed')
    .filter((run) => run.head_branch === 'main')
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, MAX_CANDIDATES);
  for (const run of waiting) {
    try {
      const theirs = targetOf(await artifacts(run.id));
      if (!theirs || theirs === target) continue;
      if (!isProven(await jobs(run.id))) {
        log(`run ${run.id} (${theirs.slice(0, 10)}) is not proven, or lost its turn`);
        continue;
      }
      const carries = carriesSafely(await compare(target, theirs));
      if (!carries.ok) {
        log(`run ${run.id} (${theirs.slice(0, 10)}): ${carries.why}`);
        continue;
      }
      return { runId: String(run.id), sha: theirs };
    } catch (error) {
      log(`run ${run.id} could not be read: ${String(error.message).slice(0, 200)}`);
    }
  }
  return null;
}

async function main() {
  const target = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  const api = (path) =>
    JSON.parse(
      execFileSync('gh', ['api', `repos/${repo}/${path}`], {
        encoding: 'utf8',
        timeout: 15_000,
        maxBuffer: 16_000_000,
      })
    );
  let successor = null;
  try {
    successor = await findSuccessor({
      target,
      runId: process.env.GITHUB_RUN_ID,
      runs: () =>
        api('actions/workflows/publish-club-arena.yml/runs?branch=main&per_page=40').workflow_runs,
      artifacts: (id) => api(`actions/runs/${id}/artifacts?per_page=100`).artifacts,
      jobs: (id) => api(`actions/runs/${id}/jobs?per_page=100`),
      compare: (from, to) => api(`compare/${from}...${to}`),
      log: (line) => console.log(line),
    });
  } catch (error) {
    console.log(
      `::warning::Could not tell whether a newer publication is ready (${String(error.message).slice(0, 200)}); this one carries on.`
    );
  }
  const lines = [
    `superseded=${successor ? 'true' : 'false'}`,
    `by_run=${successor?.runId ?? ''}`,
    `by_sha=${successor?.sha ?? ''}`,
  ];
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  console.log(
    successor
      ? `Publication ${successor.runId} is proven and carries ${target} inside ${successor.sha}.`
      : 'No newer proven publication carries this commit; this one carries on.'
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
